"""Punto de entrada de SiGAD para Render."""
import os


def iniciar():
    for nombre in ("DATABASE_URL", "SIGAD_ADMIN_KEY", "SIGAD_SECRET_KEY", "GROQ_API_KEY", "DNI_KEY_HEX"):
        if not os.getenv(nombre, "").strip():
            raise RuntimeError(f"Falta configurar {nombre} en Render.")
    if len(bytes.fromhex(os.environ["DNI_KEY_HEX"])) != 32:
        raise RuntimeError("DNI_KEY_HEX debe ser la misma clave de 32 bytes de Evaluaciones.")
    os.environ["SIGAD_PRIVATE_SCHEMA"] = "1"
    os.environ["SIGAD_HTTPS"] = "1"
    from app import app
    from waitress import serve

    serve(app, host="0.0.0.0", port=int(os.getenv("PORT", "10000")), threads=4,
          trusted_proxy="*", trusted_proxy_count=1,
          trusted_proxy_headers={"x-forwarded-for", "x-forwarded-proto"})


if __name__ == "__main__":
    iniciar()
