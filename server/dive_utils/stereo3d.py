"""Reserved stereo3d_* detection attributes used by the Track 3D Viewer."""

import copy
from typing import Any, Dict, Optional

# Keep in sync with client/src/stereo3dAttributes.ts STEREO3D_ATTRIBUTE_NAMES.
STEREO3D_ATTRIBUTE_NAMES = ('stereo3d_x', 'stereo3d_y', 'stereo3d_z')


def has_stereo3d_attributes(attributes: Optional[Dict[str, Any]]) -> bool:
    """True when the attribute definitions include all three stereo3d_* detection attributes."""
    names = {
        attr.get('name')
        for attr in (attributes or {}).values()
        if isinstance(attr, dict) and attr.get('belongs') == 'detection'
    }
    return all(name in names for name in STEREO3D_ATTRIBUTE_NAMES)


def with_stereo3d_attributes(attributes: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Return a copy of a dataset's attribute definitions with the numeric
    stereo3d_x/y/z detection attributes added. An existing detection
    attribute with the same name is kept as is, whatever its key.
    """
    result: Dict[str, Any] = copy.deepcopy(attributes) if attributes else {}
    for name in STEREO3D_ATTRIBUTE_NAMES:
        key = f'detection_{name}'
        taken = any(
            isinstance(attr, dict)
            and attr.get('name') == name
            and attr.get('belongs') == 'detection'
            for attr in result.values()
        )
        if key not in result and not taken:
            result[key] = {
                'belongs': 'detection',
                'datatype': 'number',
                'key': key,
                'name': name,
                'values': [],
            }
    return result
