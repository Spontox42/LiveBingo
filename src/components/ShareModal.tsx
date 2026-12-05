import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { Check, Copy, KeyRound, Share2, Tv, X } from 'lucide-react';
import { buildAdminRoomUrl, buildPlayerShareUrl } from '../lib/urls.ts';
import { platform } from '../platform/index.ts';

export interface ShareModalProps {
  open: boolean;
  code: string;
  title: string;
  hasPassword: boolean;
  adminKey: string | null;
  rejoinedAsCreator?: boolean;
  onClose: () => void;
  onFeedback?: (message: string) => void;
}

export function ShareModal({
  open,
  code,
  title,
  hasPassword,
  adminKey,
  rejoinedAsCreator = false,
  onClose,
  onFeedback,
}: ShareModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | 'admin' | null>(null);

  // Le lien partagé et le QR code ne contiennent JAMAIS la clé admin
  const playerShareUrl = buildPlayerShareUrl(code);
  const adminPrivateUrl = adminKey ? buildAdminRoomUrl(code, adminKey) : null;

  useEffect(() => {
    if (!open) return;
    let active = true;
    QRCode.toDataURL(playerShareUrl, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0F172A',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [open, playerShareUrl]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const markCopied = (kind: 'code' | 'link' | 'admin', msg: string) => {
    setCopiedKey(kind);
    onFeedback?.(msg);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleCopyCode = async () => {
    if (await platform.copyToClipboard(code)) {
      markCopied('code', `Code ${code} copié`);
    }
  };

  const handleCopyPlayerLink = async () => {
    if (await platform.copyToClipboard(playerShareUrl)) {
      markCopied('link', 'Lien joueurs copié (sans clé admin)');
    }
  };

  const handleNativeShare = async () => {
    const res = await platform.share({
      title: `${title} — Bingo Live`,
      text: `Rejoins la grille Bingo Live avec le code ${code}`,
      url: playerShareUrl,
    });
    if (res === 'copied') {
      markCopied('link', 'Lien joueurs copié (sans clé admin)');
    }
  };

  const handleCopyAdminLink = async () => {
    if (!adminPrivateUrl) return;
    if (await platform.copyToClipboard(adminPrivateUrl)) {
      markCopied('admin', 'Lien administrateur privé copié');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/55 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-xl p-5 sm:p-6 max-h-[92vh] overflow-y-auto space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="share-modal-title" className="text-lg font-bold text-slate-900">
              Partager la grille
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Ce lien et ce QR code ne contiennent jamais la clé administrateur.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Code 6 caractères */}
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 flex items-center justify-between gap-3">
          <div>
            <span className="block text-xs font-medium text-slate-500">Code de salle</span>
            <span className="font-mono text-2xl font-bold tracking-[0.2em] text-slate-900">
              {code}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {copiedKey === 'code' ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            Copier le code
          </button>
        </div>

        {/* QR code local */}
        <div className="flex flex-col items-center gap-2">
          <div className="p-3 rounded-2xl bg-white border border-slate-200 shadow-xs">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code pour rejoindre la salle ${code}`}
                width={200}
                height={200}
                className="w-48 h-48 block"
              />
            ) : (
              <div className="w-48 h-48 flex items-center justify-center text-xs text-slate-400">
                Génération du QR code…
              </div>
            )}
          </div>
          {hasPassword && (
            <p className="text-xs text-amber-800 font-medium">
              Salle protégée par mot de passe : pensez à le communiquer aux joueurs.
            </p>
          )}
        </div>

        {/* Lien joueurs + actions */}
        <div className="space-y-2.5">
          <input
            type="text"
            readOnly
            value={playerShareUrl}
            aria-label="Lien de partage joueurs"
            className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 bg-slate-50 font-mono text-xs text-slate-700"
          />

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void handleCopyPlayerLink()}
              className="min-h-[46px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              {copiedKey === 'link' ? (
                <Check className="w-4 h-4 text-emerald-600" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              Copier le lien
            </button>
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="min-h-[46px] px-3 rounded-xl bg-[#1D4ED8] text-white text-sm font-semibold hover:bg-[#1E40AF] inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <Share2 className="w-4 h-4" />
              Partager
            </button>
          </div>

          <Link
            to={`/r/${code}/tv`}
            onClick={onClose}
            className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 bg-slate-50 text-sm font-semibold text-slate-800 hover:bg-slate-100 inline-flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Tv className="w-4 h-4 text-[#1D4ED8]" />
            Afficher sur grand écran (Mode TV)
          </Link>
        </div>

        {/* Section séparée : lien admin privé uniquement pour le créateur */}
        {adminPrivateUrl ? (
          <div className="pt-4 border-t border-slate-100 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <KeyRound className="w-3.5 h-3.5 text-[#1D4ED8]" />
              <span>Votre lien admin privé (ne pas partager aux joueurs)</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={adminPrivateUrl}
                aria-label="Lien administrateur privé"
                className="flex-1 min-h-[40px] px-3 rounded-lg border border-slate-200 bg-slate-50 font-mono text-xs text-slate-600"
              />
              <button
                type="button"
                onClick={() => void handleCopyAdminLink()}
                className="min-h-[40px] px-3 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedKey === 'admin' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                Copier
              </button>
            </div>
          </div>
        ) : rejoinedAsCreator ? (
          <div className="pt-4 border-t border-slate-100">
            <p className="flex items-center gap-1.5 text-xs text-slate-600">
              <KeyRound className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
              <span>
                Vous êtes reconnu automatiquement comme administrateur de cette salle sur cet appareil.
              </span>
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
