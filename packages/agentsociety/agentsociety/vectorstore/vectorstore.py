import asyncio
import uuid

from fastembed import SparseTextEmbedding
from qdrant_client import QdrantClient
from qdrant_client.http import models
from qdrant_client.http.models import Distance

from ..utils.decorators import lock_decorator

__all__ = ["VectorStore"]


class VectorStore:
    """
    A class for handling similarity searches and document management using Qdrant and FastEmbed.

    - **Description**:
        - This class provides functionalities to manage embeddings and perform similarity searches over a set of documents.
        - It uses FastEmbed for generating embeddings and Qdrant for vector storage and retrieval.
        - The class initializes with an optional embedding model and Qdrant client settings.
    """

    def __init__(
        self,
        embedding: SparseTextEmbedding,
    ):
        """
        Initialize the VectorStore instance.

        - **Parameters**:
            - `embedding` (SparseTextEmbedding): The embedding model to use.
        """
        self._embeddings = embedding
        self._collection_name = "documents"
        self._lock = asyncio.Lock()
        self._client = QdrantClient(":memory:")

        self._client.create_collection(
            collection_name=self._collection_name,
            # the size is meaningless, just for compatibility
            # because we only use sparse vector
            vectors_config=models.VectorParams(size=384, distance=Distance.COSINE),
            sparse_vectors_config={
                "text-sparse": models.SparseVectorParams(
                    index=models.SparseIndexParams(
                        on_disk=False,
                    )
                )
            },
        )

    @property
    def embeddings(self):
        return self._embeddings

    @lock_decorator
    async def add_documents(
        self,
        documents: list[str],
        extra_tags: dict | None = None,
    ) -> list[str]:
        """
        Add documents to the vector store with metadata.

        - **Description**:
            - Asynchronously adds one or more documents to the vector store, associating them with an agent ID and optional extra tags.
            - Each document is converted into a vector using FastEmbed before being added to Qdrant.

        - **Args**:
            - `documents` (list[str]): A list of document strings to add.
            - `extra_tags` (Optional[dict], optional): Additional metadata tags to associate with the documents. Defaults to None.

        - **Returns**:
            - `list[str]`: List of document IDs (UUIDs) that were added to the vector store.
        """
        # Generate embeddings
        embeddings = self._embeddings.embed(documents)

        # Prepare points for Qdrant
        points = []
        for i, (doc, embedding) in enumerate(zip(documents, embeddings)):
            metadata = {"content": doc}
            if extra_tags is not None:
                metadata.update(extra_tags)

            # Generate a UUID for the point
            point_id = str(uuid.uuid4())

            points.append(
                models.PointStruct(
                    id=point_id,
                    vector={
                        "text-sparse": models.SparseVector(
                            indices=embedding.indices.tolist(),
                            values=embedding.values.tolist(),
                        )
                    },
                    payload=metadata,
                )
            )

        # Upload points to Qdrant
        self._client.upsert(collection_name=self._collection_name, points=points)

        return [point.id for point in points]

    @lock_decorator
    async def delete_documents(
        self,
        to_delete_ids: list[str],
    ):
        """
        Delete documents from the vector store by IDs.

        - **Description**:
            - Asynchronously deletes documents from the vector store based on provided document IDs.

        - **Args**:
            - `to_delete_ids` (list[str]): List of document IDs (UUIDs) to delete from the vector store.
        """
        self._client.delete(
            collection_name=self._collection_name,
            points_selector=models.PointIdsList(
                points=to_delete_ids  # type: ignore[arg-type]
            ),
        )

    @lock_decorator
    async def similarity_search(
        self,
        query: str,
        k: int = 4,
        filter: dict | None = None,
    ) -> list[tuple[str, float, dict]]:
        """查询稀疏向量索引并按相似度降序返回匹配的文档。

        :param query: 检索文本。
        :param k: 最多返回的结果数。
        :param filter: 元数据的精确值或数值区间，各条件须同时满足。
        :returns: 文本、相似度分数和元数据组成的三元组列表。
        """
        query_embedding = next(iter(self._embeddings.query_embed(query)))
        vector = models.SparseVector(
            indices=query_embedding.indices.tolist(),
            values=query_embedding.values.tolist(),
        )

        # Perform search
        must_conditions = []
        for key, value in (filter or {}).items():
            if isinstance(value, dict):
                must_conditions.append(
                    models.FieldCondition(
                        key=key,
                        range=models.Range(
                            gte=value.get("gte"),
                            lte=value.get("lte"),
                            gt=value.get("gt"),
                            lt=value.get("lt"),
                        ),
                    )
                )
            else:
                # Handle exact match filter
                must_conditions.append(
                    models.FieldCondition(key=key, match=models.MatchValue(value=value))
                )

        search_result = self._client.query_points(
            collection_name=self._collection_name,
            query=vector,
            using="text-sparse",
            limit=k,
            query_filter=models.Filter(must=must_conditions),
        )

        # Format results
        results = []
        for hit in search_result.points:
            assert hit.payload is not None
            content = hit.payload.get("content", "")
            score = hit.score
            metadata = {k: v for k, v in hit.payload.items() if k != "content"}
            results.append((content, score, metadata))

        return results
