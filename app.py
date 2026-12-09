import os
import time
from functools import wraps
from threading import Lock

from flask import (
    Flask,
    jsonify,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from flask_socketio import SocketIO, emit, join_room
from werkzeug.security import check_password_hash, generate_password_hash

import database as db
import rsa_utils

app = Flask(__name__)
app.config["SECRET_KEY"] = os.environ.get("FLASK_SECRET_KEY", "rsa-chat-secret-key-2048")

socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

# Track active socket IDs per user_id for accurate online status
online_users: dict[int, set[str]] = {}
http_last_seen: dict[int, float] = {}
http_typing: dict[tuple[int, int], float] = {}
online_lock = Lock()

db.init_db()


def login_required(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if "user_id" not in session:
            if request.path.startswith("/api/"):
                return jsonify({"error": "Unauthorized"}), 401
            return redirect(url_for("login"))
        return view(*args, **kwargs)

    return wrapped


def is_user_online(user_id: int) -> bool:
    if db.USE_REDIS:
        return user_id in db.get_redis_online_ids()
    now = time.time()
    with online_lock:
        if online_users.get(user_id):
            return True
        return (now - http_last_seen.get(user_id, 0)) < 12.0


@app.route("/")
@login_required
def index():
    user = db.get_user_by_id(session["user_id"])
    if not user:
        session.clear()
        return redirect(url_for("login"))
    return render_template("chat.html", current_user=user)


@app.route("/login", methods=["GET", "POST"])
def login():
    if "user_id" in session and db.get_user_by_id(session["user_id"]):
        return redirect(url_for("index"))

    error = None
    if request.method == "POST":
        username = request.form.get("username", "").strip().lower()
        password = request.form.get("password", "")
        user = db.get_user_by_username(username)

        if user and check_password_hash(user["password_hash"], password):
            session["user_id"] = user["id"]
            return redirect(url_for("index"))
        error = "Tên đăng nhập hoặc mật khẩu không đúng."

    return render_template("auth.html", mode="login", error=error)


@app.route("/register", methods=["GET", "POST"])
def register():
    if "user_id" in session and db.get_user_by_id(session["user_id"]):
        return redirect(url_for("index"))

    error = None
    if request.method == "POST":
        username = request.form.get("username", "").strip().lower()
        display_name = request.form.get("display_name", "").strip()
        avatar = request.form.get("avatar", "").strip()
        password = request.form.get("password", "")
        confirm = request.form.get("confirm_password", "")

        if len(username) < 3 or " " in username:
            error = "Tên đăng nhập phải từ 3 ký tự trở lên và không chứa khoảng trắng."
        elif not display_name:
            error = "Vui lòng nhập tên hiển thị."
        elif len(password) < 4:
            error = "Mật khẩu phải có ít nhất 4 ký tự."
        elif password != confirm:
            error = "Mật khẩu xác nhận không khớp."
        elif db.get_user_by_username(username):
            error = "Tên đăng nhập đã tồn tại."
        else:
            # Generate the configured RSA keypair for the new account
            public_pem, private_pem = rsa_utils.generate_rsa_keypair()
            password_hash = generate_password_hash(password)
            user_id = db.create_user(
                username=username,
                display_name=display_name,
                password_hash=password_hash,
                public_key=public_pem,
                private_key=private_pem,
                avatar=avatar,
            )
            session["user_id"] = user_id
            return redirect(url_for("index"))

    return render_template("auth.html", mode="register", error=error)


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.route("/api/me")
@login_required
def api_me():
    user = db.get_user_by_id(session["user_id"])
    if not user:
        return jsonify({"error": "User not found"}), 404
    return jsonify(
        {
            "id": user["id"],
            "username": user["username"],
            "display_name": user["display_name"],
            "avatar": user.get("avatar", ""),
            "public_key": user["public_key"],
            "private_key": user["private_key"],
            "key_bits": rsa_utils.KEY_BITS,
        }
    )


@app.route("/api/users")
@login_required
def api_users():
    current_user_id = session["user_id"]
    rows = db.get_other_users(current_user_id)
    redis_online = db.get_redis_online_ids() if db.USE_REDIS else None
    users = []
    for row in rows:
        online = (
            row["id"] in redis_online
            if redis_online is not None
            else is_user_online(row["id"])
        )
        users.append(
            {
                "id": row["id"],
                "username": row["username"],
                "display_name": row["display_name"],
                "avatar": row.get("avatar", ""),
                "public_key": row["public_key"],
                "online": online,
            }
        )
    return jsonify({"users": users})


def _decrypt_for_user(row: dict, viewer_user: dict) -> str:
    if row.get("recalled"):
        return ""
    is_sender = row["sender_id"] == viewer_user["id"]
    cipher = row["cipher_for_sender"] if is_sender else row["cipher_for_receiver"]
    try:
        return rsa_utils.decrypt_message(cipher, viewer_user["private_key"])
    except Exception:
        return "[Không thể giải mã tin nhắn]"


def _serialize_message(row: dict, viewer_user: dict) -> dict:
    recalled = bool(row.get("recalled", False))
    is_sender = row["sender_id"] == viewer_user["id"]
    cipher = "" if recalled else (
        row["cipher_for_sender"] if is_sender else row["cipher_for_receiver"]
    )
    plaintext = "" if recalled else _decrypt_for_user(row, viewer_user)

    reply_to = None
    reply_to_id = row.get("reply_to_id")
    if reply_to_id and not recalled:
        parent = db.get_message_by_id(int(reply_to_id))
        if parent:
            parent_sender = db.get_user_by_id(parent["sender_id"])
            parent_text = (
                "Tin nhắn đã được thu hồi"
                if parent.get("recalled")
                else _decrypt_for_user(parent, viewer_user)
            )
            reply_to = {
                "id": parent["id"],
                "sender_name": parent_sender["display_name"] if parent_sender else "Người dùng",
                "text": parent_text,
                "recalled": bool(parent.get("recalled", False)),
            }

    return {
        "id": row["id"],
        "sender_id": row["sender_id"],
        "receiver_id": row["receiver_id"],
        "text": plaintext,
        "cipher_preview": cipher[:72] + ("..." if len(cipher) > 72 else "") if cipher else "",
        "reply_to": reply_to,
        "reactions": {} if recalled else row.get("reactions", {}),
        "recalled": recalled,
        "created_at": row["created_at"],
    }


@app.route("/api/messages/<int:peer_id>")
@login_required
def api_messages(peer_id: int):
    current_user = db.get_user_by_id(session["user_id"])
    peer = db.get_user_by_id(peer_id)
    if not current_user or not peer:
        return jsonify({"error": "User not found"}), 404

    rows = db.get_conversation_messages(current_user["id"], peer_id)
    result = [_serialize_message(row, current_user) for row in rows]
    return jsonify({"messages": result})


@app.route("/api/messages/send", methods=["POST"])
@login_required
def api_send_message():
    data = request.get_json(silent=True) or {}
    to_user_id = data.get("to_user_id")
    text = (data.get("text") or "").strip()
    reply_to_id = data.get("reply_to_id")
    if not to_user_id or not text:
        return jsonify({"error": "Invalid payload"}), 400

    sender = db.get_user_by_id(session["user_id"])
    receiver = db.get_user_by_id(int(to_user_id))
    if not sender or not receiver:
        return jsonify({"error": "User not found"}), 404

    cipher_for_receiver = rsa_utils.encrypt_message(text, receiver["public_key"])
    cipher_for_sender = rsa_utils.encrypt_message(text, sender["public_key"])
    saved = db.save_message(
        sender_id=sender["id"],
        receiver_id=receiver["id"],
        cipher_for_receiver=cipher_for_receiver,
        cipher_for_sender=cipher_for_sender,
        reply_to_id=int(reply_to_id) if reply_to_id else None,
    )
    if db.USE_REDIS:
        db.set_redis_typing(sender["id"], receiver["id"], False)
    else:
        with online_lock:
            http_typing.pop((sender["id"], receiver["id"]), None)
    return jsonify({"message": _serialize_message(saved, sender)})


@app.route("/api/messages/react", methods=["POST"])
@login_required
def api_react_message():
    user_id = session["user_id"]
    data = request.get_json(silent=True) or {}
    message_id = data.get("message_id")
    emoji = (data.get("emoji") or "").strip()
    if not message_id or not emoji:
        return jsonify({"error": "Invalid payload"}), 400

    msg = db.get_message_by_id(int(message_id))
    if not msg or user_id not in (msg["sender_id"], msg["receiver_id"]):
        return jsonify({"error": "Forbidden"}), 403

    updated = db.toggle_reaction(int(message_id), user_id, emoji)
    if not updated:
        return jsonify({"error": "Cannot react"}), 400
    return jsonify({"message_id": updated["id"], "reactions": updated.get("reactions", {})})


@app.route("/api/messages/recall", methods=["POST"])
@login_required
def api_recall_message():
    user_id = session["user_id"]
    data = request.get_json(silent=True) or {}
    message_id = data.get("message_id")
    if not message_id:
        return jsonify({"error": "Invalid payload"}), 400

    updated = db.recall_message(int(message_id), user_id)
    if not updated:
        return jsonify({"error": "Cannot recall"}), 400
    return jsonify({"message_id": updated["id"]})


@app.route("/api/typing", methods=["POST"])
@login_required
def api_typing():
    user_id = session["user_id"]
    data = request.get_json(silent=True) or {}
    to_user_id = data.get("to_user_id")
    typing_flag = bool(data.get("typing", True))
    if to_user_id:
        if db.USE_REDIS:
            db.set_redis_typing(user_id, int(to_user_id), typing_flag)
        else:
            with online_lock:
                if typing_flag:
                    http_typing[(user_id, int(to_user_id))] = time.time() + 4.0
                else:
                    http_typing.pop((user_id, int(to_user_id)), None)
    return jsonify({"ok": True})


@app.route("/api/poll")
@login_required
def api_poll():
    user_id = session["user_id"]
    current_user = db.get_user_by_id(user_id)
    if not current_user:
        return jsonify({"error": "Unauthorized"}), 401

    if db.USE_REDIS:
        db.touch_online(user_id)
        online_ids = db.get_redis_online_ids()
        typing_ids = db.get_redis_typing_ids(user_id)
    else:
        now = time.time()
        with online_lock:
            http_last_seen[user_id] = now
            online_ids = set(online_users.keys())
            for uid, ts in list(http_last_seen.items()):
                if now - ts < 12.0:
                    online_ids.add(uid)
            typing_ids = [
                from_id
                for (from_id, to_id), exp in list(http_typing.items())
                if to_id == user_id and exp > now
            ]

    peer_id = request.args.get("peer_id", type=int)
    messages = None
    if peer_id:
        rows = db.get_conversation_messages(user_id, peer_id)
        messages = [_serialize_message(row, current_user) for row in rows]

    return jsonify(
        {
            "online_user_ids": list(online_ids),
            "typing_user_ids": typing_ids,
            "messages": messages,
        }
    )


@socketio.on("connect")
def handle_connect():
    user_id = session.get("user_id")
    if not user_id or not db.get_user_by_id(user_id):
        return False

    join_room(f"user_{user_id}")
    became_online = False
    with online_lock:
        sids = online_users.setdefault(user_id, set())
        if not sids:
            became_online = True
        sids.add(request.sid)
        current_online_ids = list(online_users.keys())

    emit("online_users_list", {"user_ids": current_online_ids})
    if became_online:
        socketio.emit(
            "user_status",
            {"user_id": user_id, "online": True},
        )


@socketio.on("disconnect")
def handle_disconnect():
    user_id = session.get("user_id")
    if not user_id:
        return

    became_offline = False
    with online_lock:
        sids = online_users.get(user_id)
        if sids and request.sid in sids:
            sids.remove(request.sid)
            if not sids:
                online_users.pop(user_id, None)
                became_offline = True

    if became_offline:
        socketio.emit(
            "user_status",
            {"user_id": user_id, "online": False},
        )


@socketio.on("typing")
def handle_typing(data):
    sender_id = session.get("user_id")
    if not sender_id or not isinstance(data, dict):
        return
    to_user_id = data.get("to_user_id")
    if to_user_id:
        socketio.emit(
            "user_typing",
            {"from_user_id": sender_id},
            room=f"user_{to_user_id}",
        )


@socketio.on("stop_typing")
def handle_stop_typing(data):
    sender_id = session.get("user_id")
    if not sender_id or not isinstance(data, dict):
        return
    to_user_id = data.get("to_user_id")
    if to_user_id:
        socketio.emit(
            "user_stop_typing",
            {"from_user_id": sender_id},
            room=f"user_{to_user_id}",
        )


@socketio.on("send_message")
def handle_send_message(data):
    sender_id = session.get("user_id")
    if not sender_id or not isinstance(data, dict):
        return

    to_user_id = data.get("to_user_id")
    text = (data.get("text") or "").strip()
    reply_to_id = data.get("reply_to_id")
    if not to_user_id or not text:
        return

    sender = db.get_user_by_id(sender_id)
    receiver = db.get_user_by_id(int(to_user_id))
    if not sender or not receiver:
        return

    # Encrypt message with the receiver's and sender's RSA public keys
    cipher_for_receiver = rsa_utils.encrypt_message(text, receiver["public_key"])
    cipher_for_sender = rsa_utils.encrypt_message(text, sender["public_key"])

    saved = db.save_message(
        sender_id=sender["id"],
        receiver_id=receiver["id"],
        cipher_for_receiver=cipher_for_receiver,
        cipher_for_sender=cipher_for_sender,
        reply_to_id=int(reply_to_id) if reply_to_id else None,
    )

    receiver_payload = _serialize_message(saved, receiver)
    sender_payload = _serialize_message(saved, sender)

    socketio.emit("new_message", receiver_payload, room=f"user_{receiver['id']}")
    socketio.emit("new_message", sender_payload, room=f"user_{sender['id']}")
    socketio.emit(
        "user_stop_typing",
        {"from_user_id": sender["id"]},
        room=f"user_{receiver['id']}",
    )


@socketio.on("react_message")
def handle_react_message(data):
    user_id = session.get("user_id")
    if not user_id or not isinstance(data, dict):
        return
    message_id = data.get("message_id")
    emoji = (data.get("emoji") or "").strip()
    if not message_id or not emoji:
        return

    msg = db.get_message_by_id(int(message_id))
    if not msg or user_id not in (msg["sender_id"], msg["receiver_id"]):
        return

    updated = db.toggle_reaction(int(message_id), user_id, emoji)
    if not updated:
        return

    payload = {
        "message_id": updated["id"],
        "reactions": updated.get("reactions", {}),
    }
    socketio.emit("message_reacted", payload, room=f"user_{updated['sender_id']}")
    socketio.emit("message_reacted", payload, room=f"user_{updated['receiver_id']}")


@socketio.on("recall_message")
def handle_recall_message(data):
    user_id = session.get("user_id")
    if not user_id or not isinstance(data, dict):
        return
    message_id = data.get("message_id")
    if not message_id:
        return

    updated = db.recall_message(int(message_id), user_id)
    if not updated:
        return

    payload = {"message_id": updated["id"]}
    socketio.emit("message_recalled", payload, room=f"user_{updated['sender_id']}")
    socketio.emit("message_recalled", payload, room=f"user_{updated['receiver_id']}")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    debug = os.environ.get("FLASK_DEBUG", "false").lower() == "true"
    socketio.run(
        app,
        host="0.0.0.0",
        port=port,
        debug=debug,
        allow_unsafe_werkzeug=True,
    )
