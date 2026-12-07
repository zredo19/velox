import { useEffect, useRef } from "react";
import { WebGLStage, webglRegistry } from "../engine/webgl/WebGLStage";

interface WebGLCanvasProps {
  onFallback: (reason: string) => void;
  onReady?: () => void;
}

export function WebGLCanvas({ onFallback, onReady }: WebGLCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onFallbackRef = useRef(onFallback);
  const onReadyRef = useRef(onReady);

  onFallbackRef.current = onFallback;
  onReadyRef.current = onReady;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const stage = new WebGLStage(canvas, {
      onFallback: (reason) => {
        onFallbackRef.current(reason);
      },
      onReady: () => {
        onReadyRef.current?.();
      },
    });

    webglRegistry.attach(stage);
    stage.start();

    return () => {
      webglRegistry.attach(null);
      stage.dispose();
    };
  }, []);

  return <canvas id="velox-canvas" ref={canvasRef} aria-hidden="true" />;
}
