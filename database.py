import json
import os
from datetime import datetime, timezone
from threading import Lock
from typing import Optional

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.environ.get("DATA_DIR") or (
    "/tmp/rsa_chat_data" if os.environ.get("VERCEL") else os.path.join(BASE_DIR, "data")
)
USERS_FILE = os.path.join(DATA_DIR, "users.txt")
MESSAGES_FILE = os.path.join(DATA_DIR, "messages.txt")

_file_lock = Lock()


def init_db() -> None:
    """Create data directory, users.txt, and messages.txt if they do not exist."""
    with _file_lock:
        os.makedirs(DATA_DIR, exist_ok=True)
        for path in (USERS_FILE, MESSAGES_FILE):
            if not os.path.exists(path):
                with open(path, "w", encoding="utf-8"):
                    pass


def _read_records(path: str) -> list[dict]:
    if not os.path.exists(path):
        return []
    records = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                records.append(json.loads(line))
    return records


def _append_record(path: str, record: dict) -> None:
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _write_records(path: str, records: list[dict]) -> None:
    with open(path, "w", encoding="utf-8") as f:
        for record in records:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def create_user(
    username: str,
    display_name: str,
    password_hash: str,
    public_key: str,
    private_key: str,
) -> int:
    with _file_lock:
        users = _read_records(USERS_FILE)
        next_id = max((u["id"] for u in users), default=0) + 1
        user = {
            "id": next_id,
            "username": username,
            "display_name": display_name,
            "password_hash": password_hash,
            "public_key": public_key,
            "private_key": private_key,
            "created_at": _now_iso(),
        }
        _append_record(USERS_FILE, user)
        return next_id


def get_user_by_username(username: str) -> Optional[dict]:
    with _file_lock:
        for user in _read_records(USERS_FILE):
            if user["username"] == username:
                return user
    return None


def get_user_by_id(user_id: int) -> Optional[dict]:
    with _file_lock:
        for user in _read_records(USERS_FILE):
            if user["id"] == user_id:
                return user
    return None


def get_other_users(current_user_id: int) -> list[dict]:
    with _file_lock:
        users = [
            {
                "id": u["id"],
                "username": u["username"],
                "display_name": u["display_name"],
                "public_key": u["public_key"],
                "created_at": u["created_at"],
            }
            for u in _read_records(USERS_FILE)
            if u["id"] != current_user_id
        ]
    users.sort(key=lambda u: u["display_name"].lower())
    return users


def save_message(
    sender_id: int,
    receiver_id: int,
    cipher_for_receiver: str,
    cipher_for_sender: str,
    reply_to_id: Optional[int] = None,
) -> dict:
    with _file_lock:
        messages = _read_records(MESSAGES_FILE)
        next_id = max((m["id"] for m in messages), default=0) + 1
        msg = {
            "id": next_id,
            "sender_id": sender_id,
            "receiver_id": receiver_id,
            "cipher_for_receiver": cipher_for_receiver,
            "cipher_for_sender": cipher_for_sender,
            "reply_to_id": reply_to_id,
            "reactions": {},
            "recalled": False,
            "created_at": _now_iso(),
        }
        _append_record(MESSAGES_FILE, msg)
        return msg


def get_message_by_id(message_id: int) -> Optional[dict]:
    with _file_lock:
        for m in _read_records(MESSAGES_FILE):
            if m["id"] == message_id:
                return m
    return None


def toggle_reaction(message_id: int, user_id: int, emoji: str) -> Optional[dict]:
    with _file_lock:
        messages = _read_records(MESSAGES_FILE)
        updated = None
        for m in messages:
            if m["id"] == message_id:
                if m.get("recalled"):
                    return None
                reactions = m.setdefault("reactions", {})
                uid_key = str(user_id)
                if reactions.get(uid_key) == emoji:
                    reactions.pop(uid_key, None)
                else:
                    reactions[uid_key] = emoji
                updated = m
                break
        if updated is not None:
            _write_records(MESSAGES_FILE, messages)
        return updated


def recall_message(message_id: int, user_id: int) -> Optional[dict]:
    with _file_lock:
        messages = _read_records(MESSAGES_FILE)
        updated = None
        for m in messages:
            if m["id"] == message_id and m["sender_id"] == user_id:
                m["recalled"] = True
                m["reactions"] = {}
                updated = m
                break
        if updated is not None:
            _write_records(MESSAGES_FILE, messages)
        return updated


def get_conversation_messages(user_a: int, user_b: int) -> list[dict]:
    with _file_lock:
        messages = _read_records(MESSAGES_FILE)
    convo = [
        m
        for m in messages
        if (m["sender_id"] == user_a and m["receiver_id"] == user_b)
        or (m["sender_id"] == user_b and m["receiver_id"] == user_a)
    ]
    convo.sort(key=lambda m: m["id"])
    return convo
