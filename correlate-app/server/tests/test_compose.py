"""br-SUMP-000009-sJpO9KMY, for the Sump's own compose file (REQ-000004-sJpO9KMY
Requirement 5): every published port binds to 127.0.0.1, and Redis is never
published."""

import re
from pathlib import Path

import yaml

COMPOSE = Path(__file__).resolve().parent.parent / "docker-compose.yml"

#: Redis's port inside the container.
REDIS_PORT = "6379"


def published_ports() -> list[str]:
    """Every `ports:` entry of every service, as written."""
    services = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]
    return [str(port) for service in services.values() for port in service.get("ports", [])]


def test_compose_publishes_ports() -> None:
    assert published_ports(), "the Sump must publish its API and ingest ports"


def test_every_published_port_is_loopback_only() -> None:
    for port in published_ports():
        assert port.startswith("127.0.0.1:"), f"{port!r} is not bound to 127.0.0.1"


def test_redis_is_not_published() -> None:
    for port in published_ports():
        container_port = re.split(r"[:/]", port.rsplit(":", 1)[-1])[0]
        assert container_port != REDIS_PORT, f"{port!r} publishes Redis"


def test_no_host_networking() -> None:
    services = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]
    for name, service in services.items():
        assert service.get("network_mode") != "host", f"{name} uses host networking"


SUPERVISORD = Path(__file__).resolve().parent.parent / "container" / "supervisord.conf"


def redis_command() -> list[str]:
    """The `redis-server` command line supervisord runs, split into words."""
    line = next(
        line
        for line in SUPERVISORD.read_text(encoding="utf-8").splitlines()
        if line.startswith("command=redis-server")
    )
    return line.removeprefix("command=").split()


def test_redis_keeps_its_data_in_the_data_volume() -> None:
    """br-RECORD-000006-sJpO9KMY: Redis appends to a file in the Sump's data
    volume, so records survive the container's restart and re-creation."""
    words = redis_command()
    option = {words[i]: words[i + 1] for i in range(1, len(words) - 1) if words[i].startswith("--")}
    assert option["--dir"] == "/var/lib/correlate-sump"
    assert option["--appendonly"] == "yes"
    assert option["--appendfsync"] == "everysec"
    compose = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))["services"]["sump"]
    assert "sump-data:/var/lib/correlate-sump" in compose["volumes"]


def test_redis_listens_on_loopback_only() -> None:
    words = redis_command()
    assert words[words.index("--bind") + 1] == "127.0.0.1"
