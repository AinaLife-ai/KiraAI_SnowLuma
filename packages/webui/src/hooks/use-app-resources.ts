import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { useApi } from '@/lib/api';
import { createAppResources } from '@/lib/app-resources';
import { startPolling } from '@/lib/polling';

export function useAppResources(pollInterval: number) {
    const api = useApi();
    const store = useMemo(() => createAppResources(api), [api]);
    const resources = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

    useEffect(() => {
        const dispose = api.stateStream({ onEvent: store.onEvent });

        return () => {
            dispose();
            store.invalidate();
        };
    }, [api, store]);

    // Reconcile SSE resources periodically; system metrics keep the faster cadence.
    useEffect(
        () =>
            startPolling(
                store.reconcile,
                pollInterval > 0 ? Math.max(pollInterval * 10, 10_000) : 0,
            ),
        [pollInterval, store],
    );
    useEffect(() => startPolling(store.refreshSystem, pollInterval), [pollInterval, store]);
    // Update check: on load, every 10 min, and again whenever the tab becomes
    // visible (startPolling's pauseWhenHidden re-ticks on visibilitychange) —
    // a new release is noticed within minutes, like KiraAI's on-load check.
    useEffect(() => startPolling(store.refreshUpdate, 10 * 60 * 1000, true), [store]);

    return {
        qqList: resources.qqList.data,
        processList: resources.processList.data,
        systemInfo: resources.systemInfo.data,
        connections: resources.connections.data,
        updateInfo: resources.updateInfo.data,
        resources,
        refreshQqList: store.refreshQqList,
        refreshProcesses: store.refreshProcesses,
        refreshSystem: store.refreshSystem,
        refreshConnections: store.refreshConnections,
        refreshUpdate: store.refreshUpdate,
    };
}
