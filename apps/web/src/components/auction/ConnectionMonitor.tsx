import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Wifi, WifiOff, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { ConnectionStatus } from '@auction-hub/shared';
import { apiRequest, onApiConnectivity } from '../../lib/api';
import { Badge, Button } from '../ui/Primitives';

export function useConnectionMonitor(wsConnected: boolean, offlineModeActive: boolean) {
  const [status, setStatus] = useState<ConnectionStatus>('ONLINE');
  const [checking, setChecking] = useState(false);

  const probeServer = useCallback(async () => {
    setChecking(true);
    try {
      await apiRequest('/api/health');
      setStatus((prev) => {
        if (prev === 'OFFLINE' || prev === 'RECONNECTING') {
          return offlineModeActive ? 'CONNECTION_RESTORED' : 'READY_TO_RESUME';
        }
        return offlineModeActive ? 'CONNECTION_RESTORED' : 'ONLINE';
      });
      return true;
    } catch {
      setStatus(typeof navigator !== 'undefined' && !navigator.onLine ? 'OFFLINE' : 'RECONNECTING');
      return false;
    } finally {
      setChecking(false);
    }
  }, [offlineModeActive]);

  useEffect(() => {
    const handleOffline = () => setStatus('OFFLINE');
    const handleOnline = () => {
      setStatus('RECONNECTING');
      void probeServer();
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    const unsub = onApiConnectivity((ok) => {
      if (!ok) setStatus('RECONNECTING');
    });
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      unsub();
    };
  }, [probeServer]);

  useEffect(() => {
    if (status === 'RECONNECTING' || status === 'OFFLINE') {
      const id = setInterval(() => {
        void probeServer();
      }, 4000);
      return () => clearInterval(id);
    }
  }, [status, probeServer]);

  useEffect(() => {
    if (wsConnected && status === 'RECONNECTING') {
      setStatus(offlineModeActive ? 'CONNECTION_RESTORED' : 'READY_TO_RESUME');
    }
  }, [wsConnected, offlineModeActive, status]);

  return { status, checking, retryNow: probeServer, markOnline: () => setStatus('ONLINE') };
}

export function ConnectionStatusBanner({
  status,
  checking,
  offlineModeActive,
  onRetry,
  onAcknowledgeResume,
}: {
  status: ConnectionStatus;
  checking: boolean;
  offlineModeActive: boolean;
  onRetry: () => void;
  onAcknowledgeResume?: () => void;
}) {
  const toneMap: Record<ConnectionStatus, 'success' | 'warning' | 'danger' | 'accent'> = {
    ONLINE: 'success',
    RECONNECTING: 'warning',
    OFFLINE: 'danger',
    CONNECTION_RESTORED: 'accent',
    READY_TO_RESUME: 'success',
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={toneMap[status]}>
        {status === 'OFFLINE' ? (
          <WifiOff className="h-3 w-3" />
        ) : status === 'RECONNECTING' ? (
          <AlertTriangle className="h-3 w-3" />
        ) : status === 'CONNECTION_RESTORED' || status === 'READY_TO_RESUME' ? (
          <CheckCircle2 className="h-3 w-3" />
        ) : (
          <Wifi className="h-3 w-3" />
        )}
        {status.replace(/_/g, ' ')}
      </Badge>

      {(status === 'OFFLINE' || status === 'RECONNECTING') && (
        <Button size="sm" variant="outline" onClick={onRetry} loading={checking}>
          <RefreshCw className="h-3 w-3" /> Retry Connection
        </Button>
      )}

      {offlineModeActive && status === 'CONNECTION_RESTORED' && (
        <span className="text-xs text-warning font-medium">
          Connection restored — reconcile offline slips before resuming.
        </span>
      )}

      {status === 'READY_TO_RESUME' && onAcknowledgeResume && (
        <Button size="sm" variant="secondary" onClick={onAcknowledgeResume}>
          Ready to Resume
        </Button>
      )}
    </div>
  );
}
