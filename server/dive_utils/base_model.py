"""Shared pydantic configuration for DIVE models."""

from numbers import Real
from typing import Any

from pydantic import BaseModel, BeforeValidator, ConfigDict
from typing_extensions import Annotated


def _truncate_to_int(value: Any) -> Any:
    if isinstance(value, Real) and not isinstance(value, (bool, int)):
        try:
            return int(value)
        except OverflowError as err:
            raise ValueError('value is not a valid integer') from err
    return value


# Clients and stored annotations may hold fractional numbers (box corners, for instance)
# where DIVE wants integers. Pydantic rejects those by default; DIVE truncates them.
LaxInt = Annotated[int, BeforeValidator(_truncate_to_int)]


# ``coerce_numbers_to_str`` leaves booleans out; use this where they can turn up.
LaxStr = Annotated[str, BeforeValidator(lambda v: str(v) if isinstance(v, bool) else v)]


class DiveModel(BaseModel):
    # Names, labels and attribute values are strings, but stored ones can be bare numbers.
    model_config = ConfigDict(coerce_numbers_to_str=True)
