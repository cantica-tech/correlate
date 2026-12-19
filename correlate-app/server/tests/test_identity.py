"""The Sump's lasting identity on `/health` (br-PROJ-000008-sJpO9KMY,
FR-000367-sJpO9KMY, TEST-000368-sJpO9KMY)."""

import os
from pathlib import Path

import fakeredis.aioredis

from correlate_sump.app import create_app
from correlate_sump.identity import IDENTITY, IDENTITY_FILE, read_identity, sump_identity
from tests.test_app import running


async def health_id(data_dir: Path) -> str | None:
    """The `id` a fresh Sump on `data_dir` reports on `/health`."""
    app = create_app(
        redis_client=fakeredis.aioredis.FakeRedis(),
        env={"SUMP_DATA_DIR": str(data_dir)},
        start_ingest=False,
    )
    async with running(app) as client:
        first = (await client.get("/health")).json().get("id")
        assert (await client.get("/health")).json().get("id") == first
    return first


async def test_the_identity_lasts_across_restarts_on_one_data_dir(tmp_path: Path) -> None:
    first = await health_id(tmp_path)
    assert first is not None and IDENTITY.match(first)
    assert await health_id(tmp_path) == first
    assert (tmp_path / IDENTITY_FILE).read_text().strip() == first
    if os.name == "posix":  # Windows has no such modes
        assert (tmp_path / IDENTITY_FILE).stat().st_mode & 0o777 == 0o600


async def test_another_data_dir_is_another_sump(tmp_path: Path) -> None:
    assert await health_id(tmp_path / "a") != await health_id(tmp_path / "b")


async def test_a_file_that_is_not_an_identity_is_left_and_none_reported(tmp_path: Path) -> None:
    (tmp_path / IDENTITY_FILE).write_text("not an identity\n")
    assert await health_id(tmp_path) is None
    assert (tmp_path / IDENTITY_FILE).read_text() == "not an identity\n"


async def test_a_data_dir_that_cannot_be_written_reports_none(tmp_path: Path) -> None:
    blocked = tmp_path / "file"
    blocked.write_text("")
    assert sump_identity(blocked / "data") is None
    assert await health_id(blocked / "data") is None


def test_an_identity_made_first_by_another_is_kept(tmp_path: Path) -> None:
    other = "sump-" + "a" * 32
    (tmp_path / IDENTITY_FILE).write_text(other + "\n")
    assert sump_identity(tmp_path) == other
    assert read_identity(tmp_path) == other
    assert not [p for p in tmp_path.iterdir() if p.name.startswith(".")]
