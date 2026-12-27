from fastapi import APIRouter, HTTPException, Query
from starlette.requests import Request
from starlette.responses import JSONResponse

from .auth import Casdoor

__all__ = ["router"]

router = APIRouter(tags=["login"])


@router.post("/signin", response_class=JSONResponse)
async def post_signin(
    request: Request,
    code: str = Query(..., min_length=1),
    state: str | None = Query(None),
):
    casdoor: Casdoor = request.app.state.casdoor
    if not casdoor.enabled:
        raise HTTPException(status_code=500, detail="Casdoor is not enabled")
    return {"token": await casdoor.exchange_code(code)}
