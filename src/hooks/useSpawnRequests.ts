import { useCallback, useEffect, useMemo, useState } from "react";
import { veloxApi } from "../lib/tauri";
import type { SpawnRequestTicket } from "../types/ipc";

export function useSpawnRequests() {
  const [tickets, setTickets] = useState<SpawnRequestTicket[]>([]);

  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;

    void veloxApi
      .listSpawnRequests()
      .then((initial) => {
        if (mounted) setTickets(initial);
      })
      .catch(() => {});

    void veloxApi
      .onSpawnRequestsUpdated((next) => {
        if (mounted) setTickets(next);
      })
      .then((fn) => {
        if (!mounted) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  const pendingSpawnRequests = useMemo(
    () => tickets.filter((t) => t.state === "pending"),
    [tickets],
  );

  const respondSpawnRequest = useCallback(
    async (requestId: string, accept: boolean): Promise<SpawnRequestTicket> => {
      const updated = await veloxApi.respondSpawnRequest(requestId, accept);
      setTickets((prev) =>
        prev.map((item) => (item.requestId === updated.requestId ? updated : item)),
      );
      return updated;
    },
    [],
  );

  const respondSpawnRequestsBatch = useCallback(
    async (requestIds: string[], accept: boolean): Promise<SpawnRequestTicket[]> => {
      const updatedList = await veloxApi.respondSpawnRequestsBatch(requestIds, accept);
      const byId = new Map(updatedList.map((u) => [u.requestId, u]));
      setTickets((prev) => prev.map((item) => byId.get(item.requestId) ?? item));
      return updatedList;
    },
    [],
  );

  return {
    spawnRequests: tickets,
    pendingSpawnRequests,
    respondSpawnRequest,
    respondSpawnRequestsBatch,
  };
}
