"""
Storage Manager for Recommendation Module
"""

import asyncio
import json
from pathlib import Path
from typing import Any


class RecommendationStorageManager:
    """
    Storage Manager for Recommendation Module
    """

    def __init__(self, data_dir: Path):
        """创建推荐数据、模型和配置目录。

        :param data_dir: 社交媒体数据根目录，推荐文件保存在其 ``recommendation`` 子目录。
        """
        self.data_dir = Path(data_dir) / "recommendation"
        self._lock = asyncio.Lock()

        # Create directories
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.models_dir = self.data_dir / "models"
        self.configs_dir = self.data_dir / "configs"
        self.models_dir.mkdir(exist_ok=True)
        self.configs_dir.mkdir(exist_ok=True)

        # File paths
        self.items_file = self.data_dir / "items.json"
        self.ratings_file = self.data_dir / "ratings.json"
        self.preferences_file = self.data_dir / "user_preferences.json"
        self.cache_file = self.data_dir / "feed_cache.json"
        self.history_file = self.data_dir / "recommendation_history.json"

    async def _read_json(self, file_path: Path) -> dict[str, Any]:
        """Read JSON file"""
        async with self._lock:
            if not file_path.exists():
                return {}

            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                return data
            except json.JSONDecodeError:
                return {}
            except Exception as e:
                raise OSError(f"Failed to read {file_path}: {e}") from e

    async def _write_json(self, file_path: Path, data: dict[str, Any]) -> None:
        """Write JSON file (atomic write)"""
        async with self._lock:
            try:
                temp_file = file_path.with_suffix(".tmp")
                with open(temp_file, "w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                temp_file.replace(file_path)
            except Exception as e:
                raise OSError(f"Failed to write {file_path}: {e}") from e

    async def _read_json_list(self, file_path: Path) -> list[dict[str, Any]]:
        """Read JSON file as a list"""
        async with self._lock:
            if not file_path.exists():
                return []

            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                return data if isinstance(data, list) else []
            except json.JSONDecodeError:
                return []
            except Exception as e:
                raise OSError(f"Failed to read {file_path}: {e}") from e

    async def _write_json_list(
        self, file_path: Path, data: list[dict[str, Any]]
    ) -> None:
        """Write JSON file as a list (atomic write)"""
        async with self._lock:
            try:
                temp_file = file_path.with_suffix(".tmp")
                with open(temp_file, "w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                temp_file.replace(file_path)
            except Exception as e:
                raise OSError(f"Failed to write {file_path}: {e}") from e

    # ===== Items =====

    async def load_items(self) -> dict[int, dict[str, Any]]:
        """读取物品目录。

        :returns: 以整数物品编号为键的属性映射。文件缺失或 JSON 解析失败时返回空字典。
        """
        data = await self._read_json(self.items_file)
        return {int(k): v for k, v in data.items()}

    async def save_items(self, items: dict[int, dict[str, Any]]) -> None:
        """以原子替换方式保存完整的物品目录。

        :param items: 以整数物品编号为键的属性映射。
        """
        data = {str(k): v for k, v in items.items()}
        await self._write_json(self.items_file, data)

    # ===== Ratings =====

    async def load_ratings(self) -> list[dict[str, Any]]:
        """读取用户评分。

        :returns: 按写入顺序排列的评分记录列表。文件缺失或 JSON 解析失败时返回空列表。
        """
        return await self._read_json_list(self.ratings_file)

    async def save_ratings(self, ratings: list[dict[str, Any]]) -> None:
        """以原子替换方式保存完整的用户评分。

        :param ratings: 按写入顺序排列的评分记录列表。
        """
        await self._write_json_list(self.ratings_file, ratings)

    # ===== User Preferences =====

    async def load_user_preferences(self) -> dict[int, dict[str, Any]]:
        """读取用户偏好。

        :returns: 以整数用户编号为键的偏好映射。文件缺失或 JSON 解析失败时返回空字典。
        """
        data = await self._read_json(self.preferences_file)
        return {int(k): v for k, v in data.items()}

    async def save_user_preferences(
        self, preferences: dict[int, dict[str, Any]]
    ) -> None:
        """以原子替换方式保存完整的用户偏好。

        :param preferences: 以整数用户编号为键的偏好映射。
        """
        data = {str(k): v for k, v in preferences.items()}
        await self._write_json(self.preferences_file, data)

    # ===== Feed Cache =====

    async def load_feed_cache(self) -> dict[str, dict[str, Any]]:
        """读取信息流缓存。

        :returns: 以 ``用户编号_算法名`` 为键的缓存映射。文件缺失或 JSON 解析失败时返回空字典。
        """
        return await self._read_json(self.cache_file)

    async def save_feed_cache(self, cache: dict[str, dict[str, Any]]) -> None:
        """以原子替换方式保存完整的信息流缓存。

        :param cache: 以 ``用户编号_算法名`` 为键的缓存映射。
        """
        await self._write_json(self.cache_file, cache)

    # ===== Recommendation History =====

    async def load_recommendation_history(self) -> list[dict[str, Any]]:
        """读取推荐历史。

        :returns: 按写入顺序排列的推荐记录列表。文件缺失或 JSON 解析失败时返回空列表。
        """
        return await self._read_json_list(self.history_file)

    async def save_recommendation_history(self, history: list[dict[str, Any]]) -> None:
        """以原子替换方式保存完整的推荐历史。

        :param history: 按写入顺序排列的推荐记录列表。
        """
        await self._write_json_list(self.history_file, history)

    # ===== Models =====

    def get_model_path(self, algorithm: str) -> Path:
        """定位算法的权重文件。

        :param algorithm: 区分不同模型文件的算法名。
        :returns: 模型目录下对应的 ``*_model.pth`` 路径。
        """
        return self.models_dir / f"{algorithm}_model.pth"

    def get_config_path(self, algorithm: str) -> Path:
        """定位算法的配置文件。

        :param algorithm: 区分不同模型文件的算法名。
        :returns: 配置目录下对应的 ``*_config.json`` 路径。
        """
        return self.configs_dir / f"{algorithm}_config.json"

    async def save_model_config(self, algorithm: str, config: dict[str, Any]) -> None:
        """原子替换指定算法的配置文件。

        :param algorithm: 区分不同模型文件的算法名。
        :param config: 可序列化为 JSON 的完整配置。
        """
        config_path = self.get_config_path(algorithm)
        await self._write_json(config_path, config)

    async def load_model_config(self, algorithm: str) -> dict[str, Any] | None:
        """读取指定算法的配置。

        :param algorithm: 区分不同模型文件的算法名。
        :returns: 配置字典。文件缺失时返回 ``None``，JSON 解析失败时返回空字典。
        """
        config_path = self.get_config_path(algorithm)
        if config_path.exists():
            return await self._read_json(config_path)
        return None


__all__ = ["RecommendationStorageManager"]
