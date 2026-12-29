# Camera Registration test rig

Generate a small RGB/UV/IR image rig with known registrations, for testing the Camera Registration panel, Auto Register and the Aligned View.

- Three cameras with different image sizes view one flat scene, panning between frames.
- The UV camera is low contrast, like UV over ice or water.
- File names carry capture timestamps. Each camera drops different frames, so local frame numbers don't match across cameras.

Requires [uv](https://docs.astral.sh/uv/).

## Generate files

```bash
uv run --script samples/scripts/cameraRegistration/generateRig.py
```

This writes `images/<camera>/` and `registration/*.json` to `./sample` next to the script. Import `images` as a multicamera dataset, then load a registration file from the viewer's Import menu.

## Import into a local web server

```bash
uv run --script samples/scripts/cameraRegistration/generateRig.py -o ./rig --upload
```

It signs in with `GIRDER_API_KEY`, or `GIRDER_USERNAME` and `GIRDER_PASSWORD`, or prompts. It prints the viewer address.

## Options

| Option | Use |
| --- | --- |
| `--registered` | Upload with all three camera pairs already registered. |
| `--drop-every 0` | Keep every frame on every camera. |
| `--jitter 0.1` | Offset the cameras' timestamps, so captures no longer match exactly. |
| `--frames`, `--seed` | Size of the rig, and a different scene. |
| `--name`, `--folder` | Dataset and folder names on the server. |
