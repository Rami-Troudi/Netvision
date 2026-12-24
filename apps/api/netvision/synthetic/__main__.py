"""``python -m netvision.synthetic``: make the synthetic network, load it and show it.

With a folder as argument, only write the files there.
"""

import asyncio
import json
import sys
import tempfile
from pathlib import Path

from ..config import get_settings
from ..load import load
from .network import make_network


def main() -> None:
    if len(sys.argv) > 1:
        print(json.dumps(make_network(Path(sys.argv[1])), indent=2))
        return
    with tempfile.TemporaryDirectory() as folder:
        make_network(Path(folder))
        print(json.dumps(asyncio.run(load(Path(folder), get_settings().database_url))))


if __name__ == "__main__":
    main()
