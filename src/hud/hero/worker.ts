/**
 * Hero WebGL2 worker: owns the OffscreenCanvas and routes protocol messages to HeroDirector.
 */
import type { HeroReply, HeroRequest } from "./protocol";
import { HeroDirector } from "./engine/director";

const port = self as unknown as {
  postMessage(message: HeroReply): void;
  onmessage: ((event: MessageEvent<HeroRequest>) => void) | null;
};

let director: HeroDirector | null = null;

function reply(message: HeroReply): void {
  port.postMessage(message);
}

port.onmessage = ({ data }) => {
  try {
    switch (data.type) {
      case "init": {
        director?.dispose();
        director = new HeroDirector({
          canvas: data.canvas,
          width: data.width,
          height: data.height,
          dpr: data.dpr,
          pinned: data.pinned,
          viewRect: data.viewRect ?? null,
          post: reply,
        });
        break;
      }
      case "resize":
        director?.resize(data.width, data.height, data.dpr, data.viewRect);
        break;
      case "viewRect":
        director?.setViewRect(data.rect);
        break;
      case "signals":
        director?.setSignals(data.signals);
        break;
      case "events":
        director?.pushEvents(data.events);
        break;
      case "mode":
        director?.setMode(data.mode);
        break;
      case "pin":
        director?.setPinned(data.scene);
        break;
      case "next":
        director?.next();
        break;
      case "orbit":
        director?.orbit(data.dx, data.dy);
        break;
      case "pan":
        director?.pan(data.dx, data.dy);
        break;
      case "zoom":
        director?.zoom(data.deltaY);
        break;
      case "interact":
        director?.setInteracting(data.active);
        break;
      case "resetCamera":
        director?.resetCamera();
        break;
      case "dispose":
        director?.dispose();
        director = null;
        break;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    reply({ type: "error", message });
  }
};
