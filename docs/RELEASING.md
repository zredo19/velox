# Publicación y auto-actualizaciones (Velox)

Cada merge a `main` publica una versión firmada, y las copias instaladas de Velox ofrecen actualizarse con un botón. No hay que crear tags ni cambiar números de versión.

## Qué pasa al abrir un PR

`.github/workflows/ci.yml` corre las pruebas de Node y de Rust, y compila `velox.exe`. Para probar el cambio antes de mergear, descarga `velox-exe` desde la ejecución de **CI** del PR (dura 7 días). Ese `.exe` no se actualiza solo.

## Qué pasa al mergear un PR

`.github/workflows/release.yml` corre en `windows-latest`:

1. Ejecuta `pnpm build`, las pruebas de Node y `cargo check --tests`. Si algo falla, no se publica nada.
2. Calcula la versión: `major.minor` sale de `src-tauri/tauri.conf.json` y el último número es el de la ejecución del workflow. Para pasar a `0.4.x`, cambia ahí la versión a `0.4.0`.
3. Compila y firma el instalador NSIS, y lo sube con `latest.json` a un borrador.
4. Publica el borrador cuando todos los archivos están subidos.

Los cambios que solo tocan `**.md`, `docs/`, `landing/`, `deploy/` o `.github/workflows/deploy-mobile.yml` no publican versión. El job solo corre en `zredo19/velox` sobre `refs/heads/main` (no en forks). También se puede lanzar a mano desde **Actions → Release Velox → Run workflow**.

## Qué hace la app

- Busca versiones nuevas 20 segundos después de abrir y luego cada minuto (si falla, espera cada vez más, hasta 10 minutos). No descarga nada por su cuenta.
- Si hay una, muestra arriba el botón **Actualizar Velox**. Al pulsarlo se descarga, con el avance en el mismo botón, y al terminar queda como **Reiniciar Velox**.
- **Nunca se cierra sola:** instala al pulsar **Reiniciar Velox** o, si ya se descargó, al cerrar Velox.
- Las compilaciones locales no llevan la clave pública, así que no se actualizan solas. En ellas el botón **Actualizar Velox** abre la página de descarga. `scripts/build-release.ps1` les pone como versión el último tag que contiene la rama (o `VELOX_BUILD_VERSION`).

La primera vez hay que instalar a mano `Velox_<versión>_x64-setup.exe` desde GitHub Releases.

## Llave de firma

La app solo instala paquetes firmados con esta llave. Está configurada así:

- **Clave pública:** `UPDATER_PUBKEY` en `release.yml`.
- **Clave privada:** secret `TAURI_SIGNING_PRIVATE_KEY` del repositorio. Si la llave tiene contraseña, va en `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

Guarda una copia de la clave privada fuera de GitHub y nunca la subas al repo. Si se pierde, las copias instaladas no aceptarán más actualizaciones y habrá que reinstalarlas a mano.

Para crear una llave nueva:

```powershell
pnpm tauri signer generate -w "$HOME\.tauri\velox.key"
```
