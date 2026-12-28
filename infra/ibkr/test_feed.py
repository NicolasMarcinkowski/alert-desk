import asyncio
import json
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from ib_async import RealTimeBar, RealTimeBarList, Ticker
import feed


def bar(age, price):
    return RealTimeBar(time=datetime.fromtimestamp(time.time() - age, timezone.utc), close=price)


async def test():
    ib = feed.IB()
    requests = []

    async def connect(*args, **kwargs):
        assert kwargs["readonly"] and not kwargs["fetchFields"]

    def request(contract, size, kind, regular):
        assert (size, kind, regular) == (5, "TRADES", True)
        requests.append(contract.symbol)
        bars = RealTimeBarList([bar(7, 42)])
        bars.contract = contract
        ib.barUpdateEvent.emit(bars, True)
        if len(requests) == 2:
            snapshot = json.loads(feed.OUTPUT.read_text())
            assert list(snapshot) == requests
            assert snapshot["SPY"]["price"] == 42
            ib.disconnectedEvent.emit()

    with patch.object(feed, "IB", return_value=ib), patch.object(ib, "connectAsync", connect), patch.object(ib, "reqRealTimeBars", request):
        await asyncio.wait_for(feed.session(), 2)
    assert requests == ["SPY", "QQQ"]
    assert json.loads(feed.OUTPUT.read_text()) == {}
    for age, price in [(90, 100), (7, -1), (7, float("nan")), (-2, 100)]:
        feed.update({}, "QQQ", bar(age, price))
        assert json.loads(feed.OUTPUT.read_text()) == {}


ROW = {"key": "NVDA270115C00140000", "symbol": "NVDA", "expiry": "20270115", "strike": 140, "right": "C"}


def test_wanted():
    assert feed.wanted_options() == {}
    for text in ["", "[]", '{"options": 3}', '{"options": [1, null, {}]}']:
        feed.WANTED.write_text(text)
        assert feed.wanted_options() == {}
    bad = [{**ROW, "key": "bad key"}, {**ROW, "symbol": "BRK B"}, {**ROW, "expiry": "2027-01-15"},
           {**ROW, "right": "X"}, {**ROW, "strike": True}, {**ROW, "strike": 0}, {**ROW, "strike": "140"},
           {k: v for k, v in ROW.items() if k != "strike"}]
    feed.WANTED.write_text(json.dumps({"options": bad + [ROW]}))
    wanted = feed.wanted_options()
    assert list(wanted) == [ROW["key"]]
    c = wanted[ROW["key"]]
    assert (c.symbol, c.lastTradeDateOrContractMonth, c.strike, c.right, c.exchange, c.multiplier, c.currency) == \
        ("NVDA", "20270115", 140.0, "C", "SMART", "100", "USD")
    rows = [{**ROW, "key": f"NVDA270115C{i:08d}", "strike": 100 + i} for i in range(25)]
    feed.WANTED.write_text(json.dumps({"options": rows}))
    assert len(feed.wanted_options()) == feed.MAX_OPTIONS == 20


async def test_options():
    ib = feed.IB()
    requested, cancelled = [], []
    # A contract IBKR does not know sits next to the real one: it must never be requested
    feed.WANTED.write_text(json.dumps({"options": [{**ROW, "key": "ZZZZ270115C00140000", "symbol": "ZZZZ"}, ROW]}))

    async def connect(*args, **kwargs):
        assert kwargs["readonly"]

    async def qualify(*contracts):
        for c in contracts:
            c.conId = 0 if c.symbol == "ZZZZ" else 1000 + int(c.strike)
        return [None if c.symbol == "ZZZZ" else c for c in contracts]

    def market_data(contract, ticks, snapshot, regulatory):
        assert (ticks, snapshot, regulatory) == ("", False, False)
        assert contract.conId, "a contract is only quoted once IBKR has recognised it"
        requested.append(Ticker(contract=contract))
        return requested[-1]

    def tick(bid, ask, kind=1):
        ticker = requested[0]
        ticker.bid, ticker.ask, ticker.marketDataType = bid, ask, kind
        ticker.time = datetime.now(timezone.utc)
        ib.pendingTickersEvent.emit({ticker})

    def published():
        return json.loads(feed.OUTPUT.read_text())

    with patch.object(feed, "IB", return_value=ib), patch.object(ib, "connectAsync", connect), \
            patch.object(ib, "reqRealTimeBars", lambda *a: None), patch.object(ib, "reqMktData", market_data), \
            patch.object(ib, "qualifyContractsAsync", qualify), \
            patch.object(ib, "cancelMktData", lambda contract: cancelled.append(contract)), \
            patch.object(feed, "TICK", 0.02), patch.object(feed, "PING_EVERY", 10**9):
        running = asyncio.ensure_future(feed.session())
        await asyncio.sleep(0.1)
        assert [t.contract.symbol for t in requested] == ["NVDA"]
        assert published() == {}  # subscribed, nothing quoted yet
        before = int(time.time() * 1000)
        tick(7.9, 8.1)
        await asyncio.sleep(0.1)
        quote = published()["options"][ROW["key"]]
        assert (quote["bid"], quote["ask"]) == (7.9, 8.1) and before <= quote["ts"] <= before + 1000
        for bid, ask, kind in [(-1, 8.1, 1), (float("nan"), 8.1, 1), (8.2, 8.1, 1), (7.9, 8.1, 2), (7.9, 8.1, 3)]:
            tick(7.9, 8.1)
            await asyncio.sleep(0.1)
            assert ROW["key"] in published()["options"]
            tick(bid, ask, kind)  # no bid, crossed, frozen or delayed data: the quote is withdrawn
            await asyncio.sleep(0.1)
            assert published() == {}, (bid, ask, kind)
        tick(7.9, 8.1)
        await asyncio.sleep(0.1)
        feed.WANTED.write_text(json.dumps({"options": []}))  # plan closed in the app
        await asyncio.sleep(0.3)
        assert [c.symbol for c in cancelled] == ["NVDA"] and published() == {}
        tick(7.9, 8.1)  # a late tick of a cancelled subscription is ignored
        await asyncio.sleep(0.1)
        assert published() == {}
        feed.WANTED.write_text(json.dumps({"options": [ROW]}))  # followed again
        await asyncio.sleep(0.3)
        assert len(requested) == 2
        ib.disconnectedEvent.emit()
        await asyncio.wait_for(running, 2)
    assert published() == {}


asyncio.run(test())
with patch.object(feed, "WANTED", Path(tempfile.mkdtemp()) / "options.json"):
    test_wanted()
    asyncio.run(test_options())
print("feed ok")
