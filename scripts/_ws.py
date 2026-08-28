"""A minimal WebSocket client, stdlib only.

Home Assistant's HACS integration registers no services, so the one thing a
release needs — making HACS re-read the repository so it notices a new
release — is only reachable over the websocket API. Rather than make the
release script depend on aiohttp, which would put a virtualenv between a fresh
clone and a working release, this implements just enough of RFC 6455: a client
handshake, masked text frames out, unmasked frames in.

Deliberately small. It speaks only what HA's websocket API needs.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import socket
import ssl
import struct
from urllib.parse import urlparse

_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class WebSocketError(Exception):
    pass


class WebSocket:
    """Text-frame websocket client, enough for HA's JSON API."""

    def __init__(self, url: str, timeout: float = 30.0) -> None:
        parsed = urlparse(url)
        secure = parsed.scheme == "wss"
        host = parsed.hostname
        if not host:
            raise WebSocketError(f"no host in {url!r}")
        port = parsed.port or (443 if secure else 80)
        path = parsed.path or "/"

        raw = socket.create_connection((host, port), timeout=timeout)
        self._sock = (
            ssl.create_default_context().wrap_socket(raw, server_hostname=host)
            if secure else raw
        )
        self._buf = b""
        self._handshake(host, path)

    def _handshake(self, host: str, path: str) -> None:
        key = base64.b64encode(os.urandom(16)).decode()
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            "\r\n"
        )
        self._sock.sendall(request.encode())

        header = b""
        while b"\r\n\r\n" not in header:
            chunk = self._sock.recv(4096)
            if not chunk:
                raise WebSocketError("connection closed during handshake")
            header += chunk
        head, _, rest = header.partition(b"\r\n\r\n")
        self._buf = rest
        first = head.split(b"\r\n", 1)[0].decode(errors="replace")
        if "101" not in first:
            raise WebSocketError(f"upgrade refused: {first}")

        expected = base64.b64encode(
            hashlib.sha1((key + _GUID).encode()).digest()
        ).decode()
        for line in head.decode(errors="replace").split("\r\n")[1:]:
            name, _, value = line.partition(":")
            if name.strip().lower() == "sec-websocket-accept":
                if value.strip() != expected:
                    raise WebSocketError("bad Sec-WebSocket-Accept")
                break

    # ------------------------------------------------------------------ io

    def send_json(self, payload: dict) -> None:
        data = json.dumps(payload).encode()
        header = bytearray([0x81])  # FIN + text opcode
        length = len(data)
        if length < 126:
            header.append(0x80 | length)
        elif length < 1 << 16:
            header.append(0x80 | 126)
            header += struct.pack(">H", length)
        else:
            header.append(0x80 | 127)
            header += struct.pack(">Q", length)
        mask = os.urandom(4)          # clients must mask
        header += mask
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        self._sock.sendall(bytes(header) + masked)

    def _read(self, n: int) -> bytes:
        while len(self._buf) < n:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise WebSocketError("connection closed")
            self._buf += chunk
        out, self._buf = self._buf[:n], self._buf[n:]
        return out

    def recv_json(self) -> dict:
        """Next text frame, decoded. Control frames are handled transparently."""
        while True:
            b0, b1 = self._read(2)
            opcode = b0 & 0x0F
            length = b1 & 0x7F
            if length == 126:
                length = struct.unpack(">H", self._read(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", self._read(8))[0]
            masked = bool(b1 & 0x80)
            mask = self._read(4) if masked else b""
            payload = self._read(length)
            if masked:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))

            if opcode == 0x8:                      # close
                raise WebSocketError("server closed the connection")
            if opcode == 0x9:                      # ping -> pong
                self._sock.sendall(bytes([0x8A, 0x80]) + os.urandom(4))
                continue
            if opcode == 0xA:                      # pong
                continue
            if opcode in (0x1, 0x2):
                return json.loads(payload.decode())
            # continuation/unknown: ignore and keep reading

    def close(self) -> None:
        try:
            self._sock.sendall(bytes([0x88, 0x80]) + os.urandom(4))
        except OSError:
            pass
        finally:
            try:
                self._sock.close()
            except OSError:
                pass

    def __enter__(self) -> "WebSocket":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()


class HaWebSocket:
    """Authenticated HA websocket with incrementing message ids."""

    def __init__(self, http_url: str, token: str, timeout: float = 30.0) -> None:
        ws_url = http_url.rstrip("/").replace("https://", "wss://").replace(
            "http://", "ws://") + "/api/websocket"
        self._ws = WebSocket(ws_url, timeout=timeout)
        self._id = 0
        self._ws.recv_json()                       # auth_required
        self._ws.send_json({"type": "auth", "access_token": token})
        if self._ws.recv_json().get("type") != "auth_ok":
            raise WebSocketError("websocket auth rejected — check HA_TOKEN")

    def call(self, payload: dict) -> dict:
        self._id += 1
        self._ws.send_json({"id": self._id, **payload})
        while True:
            msg = self._ws.recv_json()
            # Skip events and replies to other ids.
            if msg.get("id") == self._id and msg.get("type") == "result":
                return msg

    def close(self) -> None:
        self._ws.close()

    def __enter__(self) -> "HaWebSocket":
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
