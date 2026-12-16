import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Download, QrCode } from 'lucide-react';
import { Button, Card, useToast } from '../ui/Primitives';

interface EventQrCardProps {
  eventName: string;
  inviteCode: string;
  compact?: boolean;
}

export function EventQrCard({ eventName, inviteCode, compact = false }: EventQrCardProps) {
  const { pushToast } = useToast();
  const [dataUrl, setDataUrl] = useState<string>('');
  const joinUrl = `${window.location.origin}/join/${inviteCode}`;

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(joinUrl, {
      width: compact ? 180 : 240,
      margin: 2,
      color: {
        dark: '#080D1A',
        light: '#F4F7FC',
      },
    })
      .then((url) => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [joinUrl, compact]);

  const downloadQr = () => {
    if (!dataUrl) return;
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${inviteCode}-qr.png`;
    link.click();
  };

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-base font-bold flex items-center gap-2">
          <QrCode className="h-4 w-4 text-accent" />
          Event QR Code & Invite Link
        </h3>
        <span className="font-mono text-xs text-accent font-bold">{inviteCode}</span>
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-4">
        <div className="rounded-2xl bg-[#F4F7FC] p-2.5 border border-border shrink-0">
          {dataUrl ? (
            <img
              src={dataUrl}
              alt={`Join QR code for ${eventName}`}
              className={compact ? 'w-32 h-32' : 'w-40 h-40'}
            />
          ) : (
            <div className={`${compact ? 'w-32 h-32' : 'w-40 h-40'} flex items-center justify-center text-xs text-bg-primary`}>
              Generating QR...
            </div>
          )}
        </div>

        <div className="flex-1 min-w-0 space-y-3 w-full">
          <p className="text-xs text-text-secondary">
            Scan with any participant device or share the link below so Users can join{' '}
            <strong className="text-text-primary">{eventName}</strong> directly.
          </p>
          <div className="rounded-xl bg-bg-secondary px-3 py-2 border border-border text-xs font-mono text-accent truncate">
            {joinUrl}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="whitespace-nowrap"
              onClick={() => {
                navigator.clipboard?.writeText(joinUrl);
                pushToast({ tone: 'info', title: 'Invitation link copied' });
              }}
            >
              <Copy className="h-3.5 w-3.5" /> Copy Join Link
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="whitespace-nowrap"
              disabled={!dataUrl}
              onClick={downloadQr}
            >
              <Download className="h-3.5 w-3.5" /> Download QR
            </Button>
          </div>
        </div>
      </div>
    </Card>
  );
}
