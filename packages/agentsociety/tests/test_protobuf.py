"""验证旧版城市地图在不同 protobuf 版本下的默认字段语义。"""

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from pycityproto.city.map.v2 import map_pb2

with patch("requests.get", return_value=SimpleNamespace(status_code=200)):
    from agentsociety.environment.mapdata import MapConfig, MapData
    from agentsociety.environment.utils.protobuf import async_parse, parse, pb2dict
    from agentsociety.s3 import S3Config


class ProtobufTests(IsolatedAsyncioTestCase):
    async def test_default_fields_and_original_messages(self):
        aoi = map_pb2.Map().aois.add(id=1)
        result = pb2dict(aoi)
        self.assertEqual(result["type"], 0)
        self.assertEqual(result["poi_ids"], [])
        self.assertNotIn("area", result)
        self.assertEqual(parse(aoi, True), result)
        self.assertIs(parse(aoi, False), aoi)
        fetch = AsyncMock(return_value=aoi)
        self.assertEqual(await async_parse(fetch(), True), result)
        self.assertIs(await async_parse(fetch(), False), aoi)

    async def test_uncached_map_with_zero_coordinates(self):
        city = map_pb2.Map()
        city.header.projection = "+proj=longlat +datum=WGS84"
        point = city.aois.add(id=1).positions.add(x=0, y=0)
        city.pois.add(id=2, aoi_id=1).position.CopyFrom(point)
        polygon = city.aois.add(id=3, area=0.5)
        for x, y in [(0, 0), (1, 0), (0, 1)]:
            polygon.positions.add(x=x, y=y)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "city.pb"
            path.write_bytes(city.SerializeToString())
            data = MapData(MapConfig(file_path=str(path)), S3Config())
        self.assertEqual(data.header["north"], 0)
        self.assertEqual(data.get_aoi(1)["shapely_xy"].x, 0)
        self.assertEqual(data.get_poi(2)["position"]["y"], 0)
        self.assertEqual(data.get_aoi(1)["shapely_lnglat"].x, 0)
        self.assertAlmostEqual(data.get_aoi(3)["shapely_lnglat"].area, 0.5)
