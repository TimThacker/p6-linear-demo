"""Serve docs/ locally with correct MIME types (Windows' registry can map .js to text/plain).

    python serve.py [port]
"""

import functools
import http.server
import sys
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".html": "text/html"}


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8768
docs = Path(__file__).resolve().parent / "docs"
http.server.ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=str(docs))).serve_forever()
