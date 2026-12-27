from pydantic import BaseModel, ConfigDict

from ...storage import metric

__all__ = ["metric", "ApiMetric"]

# API Models

class ApiMetric(BaseModel):
    """Metric model for API"""

    key: str
    """Metric key"""
    value: float
    """Metric value"""
    step: int
    """Step number"""

    model_config = ConfigDict(from_attributes=True)
