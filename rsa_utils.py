import base64
import rsa

KEY_BITS = 2048
# 2048-bit RSA (256 bytes) with PKCS#1 v1.5 padding supports up to 245 bytes per block.
MAX_CHUNK_BYTES = 200


def generate_rsa_keypair() -> tuple[str, str]:
    """Generate a 2048-bit RSA keypair and return (public_pem, private_pem)."""
    public_key, private_key = rsa.newkeys(KEY_BITS)
    public_pem = public_key.save_pkcs1(format="PEM").decode("utf-8")
    private_pem = private_key.save_pkcs1(format="PEM").decode("utf-8")
    return public_pem, private_pem


def encrypt_message(plaintext: str, public_pem: str) -> str:
    """Encrypt a UTF-8 string using a 2048-bit RSA public key (chunked)."""
    public_key = rsa.PublicKey.load_pkcs1(public_pem.encode("utf-8"))
    raw_bytes = plaintext.encode("utf-8")
    if not raw_bytes:
        return ""

    encrypted_chunks = []
    for i in range(0, len(raw_bytes), MAX_CHUNK_BYTES):
        chunk = raw_bytes[i : i + MAX_CHUNK_BYTES]
        cipher_bytes = rsa.encrypt(chunk, public_key)
        encrypted_chunks.append(base64.b64encode(cipher_bytes).decode("ascii"))
    return ".".join(encrypted_chunks)


def decrypt_message(ciphertext: str, private_pem: str) -> str:
    """Decrypt a chunked RSA-encrypted string using the 2048-bit private key."""
    if not ciphertext:
        return ""
    private_key = rsa.PrivateKey.load_pkcs1(private_pem.encode("utf-8"))
    decrypted_bytes = bytearray()
    for b64_chunk in ciphertext.split("."):
        cipher_bytes = base64.b64decode(b64_chunk.encode("ascii"))
        decrypted_bytes.extend(rsa.decrypt(cipher_bytes, private_key))
    return decrypted_bytes.decode("utf-8")
