import asyncio
import json
import time
from datetime import datetime, timezone
from unittest.mock import patch
from ib_async import RealTimeBar, RealTimeBarList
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


asyncio.run(test())
