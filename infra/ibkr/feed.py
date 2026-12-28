"""Write only fresh US regular-session trade bars and live option quotes. No account data leaves this process."""
import asyncio
import json
import logging
import math
import re
import time
from pathlib import Path

from ib_async import IB, Option, StartupFetch, Stock

OUTPUT = Path("/quotes/market.json")
WANTED = Path("/wanted/options.json")
SYMBOLS = ("SPY", "QQQ")
MAX_OPTIONS = 20
TICK = 2  # seconds between loop wake-ups
SYNC_EVERY = 5  # loop ticks between two reads of the wanted contracts
PING_EVERY = 30  # loop ticks between two keep-alive requests
KEY = re.compile(r"[A-Z0-9.]{8,24}")
SYMBOL = re.compile(r"[A-Z]{1,6}")
EXPIRY = re.compile(r"20\d{6}")
logging.getLogger("ib_async").setLevel(logging.CRITICAL)


def publish(snapshot):
    tmp = OUTPUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(snapshot, allow_nan=False))
    tmp.replace(OUTPUT)


def update(snapshot, symbol, bar):
    end = int(bar.time.timestamp()) + 5
    if 0 <= time.time() - end <= 25 and math.isfinite(bar.close) and bar.close > 0:
        snapshot[symbol] = {"price": bar.close, "ts": end * 1000}
        publish(snapshot)


def wanted_options():
    """Option contracts the app follows, keyed by the app's own id. Malformed rows are ignored."""
    try:
        rows = json.loads(WANTED.read_text())["options"]
    except (OSError, ValueError, KeyError, TypeError):
        return {}
    wanted = {}
    for row in rows if isinstance(rows, list) else ():
        if len(wanted) == MAX_OPTIONS:
            break
        if not isinstance(row, dict):
            continue
        key, symbol, expiry, strike, right = (row.get(k) for k in ("key", "symbol", "expiry", "strike", "right"))
        if (
            isinstance(key, str) and KEY.fullmatch(key)
            and isinstance(symbol, str) and SYMBOL.fullmatch(symbol)
            and isinstance(expiry, str) and EXPIRY.fullmatch(expiry)
            and right in ("C", "P")
            and type(strike) in (int, float) and math.isfinite(strike) and strike > 0
        ):
            wanted[key] = Option(symbol, expiry, float(strike), right, "SMART", "100", "USD")
    return wanted


def option_quote(ticker):
    """Live two-sided quote stamped with the time of its last tick, else None."""
    bid, ask, at = ticker.bid, ticker.ask, ticker.time
    if at is None or ticker.marketDataType != 1:
        return None
    if not (math.isfinite(bid) and math.isfinite(ask) and 0 < bid <= ask):
        return None
    return {"bid": bid, "ask": ask, "ts": int(at.timestamp() * 1000)}


async def session():
    ib = IB()
    reset = asyncio.Event()
    snapshot = {}
    tickers = {}
    pending = set()
    unknown = set()  # wanted contracts IBKR does not know: not asked again while still wanted

    def on_error(req_id, code, message, *args):
        if code in (1100, 1101, 1300, 10225, 504):
            reset.set()
        if code < 2100 or code >= 2200:
            print("IBKR code", code)

    def on_bar(bars, new):
        if new and bars:
            update(snapshot, bars.contract.symbol, bars[-1])
            del bars[:-2]

    def refresh(key):
        """Mirror one option ticker into the snapshot. The 'options' entry exists only while it holds a quote."""
        quote = option_quote(tickers[key]) if key in tickers else None
        options = snapshot.get("options", {})
        if quote is None:
            if options.pop(key, None) is None:
                return
        elif options.get(key) == quote:
            return
        else:
            options[key] = quote
        if options:
            snapshot["options"] = options
        else:
            snapshot.pop("options", None)
        pending.add(key)

    def on_tickers(updated):
        for key, ticker in tickers.items():
            if ticker in updated:
                refresh(key)

    async def sync():
        wanted = wanted_options()
        unknown.intersection_update(wanted)
        for key in [k for k in tickers if k not in wanted]:
            ib.cancelMktData(tickers.pop(key).contract)
            refresh(key)
        fresh = [(k, c) for k, c in wanted.items() if k not in tickers and k not in unknown]
        if not fresh:
            return
        # The library refuses to quote a contract without its IBKR id (conId):
        # have it recognised first. A failure here must not stop SPY / QQQ.
        try:
            found = await asyncio.wait_for(ib.qualifyContractsAsync(*(c for _, c in fresh)), 15)
        except Exception as exc:
            print("option contracts not recognised:", type(exc).__name__)
            return
        for (key, _), contract in zip(fresh, found):
            if getattr(contract, "conId", 0):
                tickers[key] = ib.reqMktData(contract, "", False, False)
            else:
                unknown.add(key)

    ib.errorEvent += on_error
    ib.disconnectedEvent += reset.set
    ib.barUpdateEvent += on_bar
    ib.pendingTickersEvent += on_tickers
    try:
        # Aucune donnée de compte au démarrage. Un drapeau vide et non 0 : la
        # bibliothèque refuse un entier (TypeError à la connexion, vu le 28 déc. 2026).
        await ib.connectAsync("gateway", 4003, clientId=37, readonly=True, timeout=15, fetchFields=StartupFetch(0))
        for symbol in SYMBOLS:
            ib.reqRealTimeBars(Stock(symbol, "SMART", "USD"), 5, "TRADES", True)
        print("SPY / QQQ subscriptions requested")
        ticks = 0
        while not reset.is_set():
            if ticks % SYNC_EVERY == 0:
                await sync()
            if pending:
                pending.clear()
                publish(snapshot)
            try:
                await asyncio.wait_for(reset.wait(), TICK)
            except TimeoutError:
                ticks += 1
                if ticks % PING_EVERY == 0:
                    await asyncio.wait_for(ib.reqCurrentTimeAsync(), 15)
    finally:
        ib.disconnect()
        publish({})


async def main():
    publish({})
    while True:
        try:
            await session()
        except Exception as exc:
            print("IBKR unavailable:", type(exc).__name__)
        await asyncio.sleep(30)


if __name__ == "__main__":
    asyncio.run(main())
