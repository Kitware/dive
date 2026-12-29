# DIVE server

The repo-wide rules are in the root [AGENTS.md](../AGENTS.md).

## Layout

| Package | Contents |
| --- | --- |
| `dive_server` | The Girder plugin (REST endpoints). |
| `dive_tasks` | Celery jobs: pipelines, training, transcoding, postprocess. |
| `dive_utils` | Models, serializers and constants shared by both. |

Each serializer here has a desktop twin in `client/platform/desktop/backend/serializers/`. Keep both in step.

## Rules

- Endpoints return quickly. Anything that walks many items, decodes media or calls VIAME runs as a job in `dive_tasks`.
- Jobs must survive a long queue wait:
  - Use tokens that outlive the wait.
  - Report their end on every path, including failure and cancel.
  - Take the GPU reservation when they use a GPU.
- Don't add custom DIVE machinery for something Girder already provides (job status and progress, email, auth tokens).
- Run `tox -e format` (black + isort) before `tox -e lint`.

## Tests

- `tests/test_*.py`. Mark tests that need a live Girder with `@pytest.mark.integration`; CI runs only the unit tests.
- `scripts/generateLargeDataset.py` generates a large dataset for performance checks.
