"""Write only fresh US regular-session trade bars. No account data leaves this process."""
import asyncio
import json
import logging
import math
import time
from pathlib import Path

from ib_async import IB, Stock

OUTPUT = Path("/quotes/market.json")
SYMBOLS = ("SPY", "QQQ")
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


async def session():
    ib = IB()
    reset = asyncio.Event()
    snapshot = {}

    def on_error(req_id, code, message, *args):
        if code in (1100, 1101, 1300, 10225, 504):
            reset.set()
        if code < 2100 or code >= 2200:
            print("IBKR code", code)

    def on_bar(bars, new):
        if new and bars:
            update(snapshot, bars.contract.symbol, bars[-1])
            del bars[:-2]

    ib.errorEvent += on_error
    ib.disconnectedEvent += reset.set
    ib.barUpdateEvent += on_bar
    try:
        await ib.connectAsync("gateway", 4003, clientId=37, readonly=True, timeout=15, fetchFields=0)
        for symbol in SYMBOLS:
            ib.reqRealTimeBars(Stock(symbol, "SMART", "USD"), 5, "TRADES", True)
        print("SPY / QQQ subscriptions requested")
        while not reset.is_set():
            try:
                await asyncio.wait_for(reset.wait(), 60)
            except TimeoutError:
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
