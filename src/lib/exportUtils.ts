import { computeRoundScoring } from '../../shared/scoring.ts';
import type { PublicPlayer, PublicRoomState, RoomEvent, RoomRound } from '../../shared/types.ts';
import { formatClaimTime, formatLocalTimeHHmm, getContrastTextColor } from './colorContrast.ts';

/**
 * Neutralise l'injection de formules tableur (Excel/Calc) et échappe selon RFC 4180.
 */
function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const EVENT_TYPE_LABELS: Record<RoomEvent['type'], string> = {
  room_created: 'Salle créée',
  player_joined: 'Joueur rejoint',
  player_updated: 'Profil modifié',
  player_renamed: 'Joueur renommé',
  player_kicked: 'Joueur exclu',
  cell_claimed: 'Case validée',
  cell_claim_pending: 'Validation en attente',
  cell_claim_approved: 'Validation acceptée',
  cell_claim_rejected: 'Validation refusée',
  cell_unclaimed: 'Validation annulée',
  cell_edited: 'Case modifiée',
  round_started: 'Nouvelle manche',
  room_status_changed: 'État/chrono modifié',
  rules_updated: 'Règles modifiées',
  room_updated: 'Salle mise à jour',
};

/**
 * Construit le contenu CSV UTF-8 (avec BOM pour Excel) de l'historique complet de la salle
 * ou d'une manche spécifique.
 */
export function buildHistoryCsv(
  room: PublicRoomState,
  filterRound?: number | null
): string {
  const playersById = new Map<string, PublicPlayer>();
  for (const p of room.players) {
    playersById.set(p.id, p);
  }
  const roundsByNum = new Map<number, RoomRound>();
  for (const r of room.rounds) {
    roundsByNum.set(r.round, r);
  }

  const events = room.events.filter((ev) =>
    filterRound !== undefined && filterRound !== null ? ev.round === filterRound : true
  );

  const header = [
    'Salle',
    'Manche',
    'Horodatage UTC',
    'Heure locale',
    'Événement',
    'Joueur',
    'Case #',
    'Texte de la case',
  ];

  const rows: string[] = [header.map(escapeCsvCell).join(',')];

  for (const ev of events) {
    const actor = ev.playerId ? playersById.get(ev.playerId)?.pseudo ?? ev.playerId : '';
    const roundObj = roundsByNum.get(ev.round);
    const cellText =
      ev.cellIndex !== null && roundObj?.cells[ev.cellIndex]
        ? roundObj.cells[ev.cellIndex].text
        : '';

    const line = [
      room.code,
      String(ev.round),
      ev.at,
      formatLocalTimeHHmm(ev.at),
      EVENT_TYPE_LABELS[ev.type] ?? ev.type,
      actor,
      ev.cellIndex !== null ? String(ev.cellIndex + 1) : '',
      cellText,
    ];
    rows.push(line.map(escapeCsvCell).join(','));
  }

  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }

  // Tronque la dernière ligne si trop large
  if (lines.length > 0) {
    const lastIdx = lines.length - 1;
    let last = lines[lastIdx];
    while (last.length > 3 && ctx.measureText(last).width > maxWidth) {
      last = `${last.slice(0, -2)}…`;
    }
    lines[lastIdx] = last;
  }
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Génère une image PNG haute définition de la grille finale (avec couleurs, bandes partagées,
 * motifs gagnants et classement résumé) via Canvas 2D natif.
 */
export async function renderGridToPngBlob(
  room: PublicRoomState,
  round: RoomRound
): Promise<Blob> {
  const width = 1200;
  const padding = 48;
  const headerHeight = 112;
  const gridGap = 14;
  const gridWidth = width - padding * 2;
  const cellSize = Math.floor((gridWidth - gridGap * (room.size - 1)) / room.size);
  const gridHeight = cellSize * room.size + gridGap * (room.size - 1);
  const footerHeight = 124;
  const height = padding + headerHeight + gridHeight + footerHeight + padding;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D indisponible dans ce navigateur.');
  }

  const playersById = new Map<string, PublicPlayer>();
  for (const p of room.players) {
    playersById.set(p.id, p);
  }
  const scoring = computeRoundScoring(
    round,
    room.size,
    room.settings,
    room.players.map((p) => p.id)
  );
  const nowMs = Date.now();
  const roundStartedAt = round.startedAt ?? room.timer.startedAt ?? room.createdAt;

  // Fond général clair
  ctx.fillStyle = '#F6F7F9';
  ctx.fillRect(0, 0, width, height);

  // En-tête
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 38px Inter, system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(room.title.slice(0, 46), padding, padding);

  ctx.fillStyle = '#475569';
  ctx.font = '500 21px Inter, system-ui, -apple-system, sans-serif';
  const subtitle = `Bingo Live · Salle ${room.code} · Manche ${round.round} · Grille ${room.size}×${room.size}`;
  ctx.fillText(subtitle, padding, padding + 52);

  if (scoring.completedPatterns.length > 0) {
    ctx.fillStyle = '#B45309';
    ctx.font = '700 20px Inter, system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(
      `🏆 ${scoring.completedPatterns.length} ${scoring.completedPatterns.length > 1 ? 'motifs complétés' : 'motif complété'}`,
      width - padding,
      padding + 12
    );
  }

  const gridTop = padding + headerHeight;

  // Dessin de chaque case
  for (let i = 0; i < round.cells.length; i += 1) {
    const cell = round.cells[i];
    const row = Math.floor(i / room.size);
    const col = i % room.size;
    const x = padding + col * (cellSize + gridGap);
    const y = gridTop + row * (cellSize + gridGap);

    const approvedClaims = cell.isFreeCenter
      ? []
      : cell.claims.filter((c) => c.status !== 'pending');
    const isWin = scoring.winningCellIndices.has(i);

    ctx.save();
    drawRoundedRect(ctx, x, y, cellSize, cellSize, 18);
    ctx.clip();

    if (cell.isFreeCenter) {
      ctx.fillStyle = '#FFFBEB';
      ctx.fillRect(x, y, cellSize, cellSize);
    } else if (approvedClaims.length === 0) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(x, y, cellSize, cellSize);
    } else if (approvedClaims.length === 1) {
      const p = playersById.get(approvedClaims[0].playerId);
      ctx.fillStyle = p?.color ?? '#334155';
      ctx.fillRect(x, y, cellSize, cellSize);
    } else {
      const bandW = cellSize / approvedClaims.length;
      approvedClaims.forEach((cl, idx) => {
        const p = playersById.get(cl.playerId);
        ctx.fillStyle = p?.color ?? '#334155';
        ctx.fillRect(x + idx * bandW, y, bandW + 1, cellSize);
      });
    }

    // Texte + emoji
    const textColor = cell.isFreeCenter
      ? '#78350F'
      : approvedClaims.length === 1
        ? getContrastTextColor(playersById.get(approvedClaims[0].playerId)?.color ?? '#334155')
        : '#0F172A';

    if (approvedClaims.length > 1) {
      drawRoundedRect(ctx, x + 10, y + 14, cellSize - 20, cellSize - 56, 12);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.fill();
    }

    const baseFontPx = room.size <= 3 ? 24 : room.size === 4 ? 20 : room.size === 5 ? 17 : 14;
    ctx.fillStyle = textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const centerX = x + cellSize / 2;
    let centerY = y + (cellSize - 26) / 2;

    if (cell.emoji) {
      ctx.font = `${baseFontPx + 10}px sans-serif`;
      ctx.fillText(cell.emoji, centerX, centerY - baseFontPx * 0.9);
      centerY += baseFontPx * 0.65;
    }

    ctx.font = `600 ${baseFontPx}px Inter, system-ui, -apple-system, sans-serif`;
    const wrapped = wrapCanvasText(ctx, cell.text, cellSize - 28, 3);
    const lineHeight = baseFontPx * 1.2;
    const startY = centerY - ((wrapped.length - 1) * lineHeight) / 2;
    wrapped.forEach((line, idx) => {
      ctx.fillText(line, centerX, startY + idx * lineHeight);
    });

    // Pied de case (pseudo + heure)
    const metaFontPx = room.size <= 4 ? 14 : 12;
    if (cell.isFreeCenter) {
      ctx.fillStyle = '#92400E';
      ctx.font = `700 ${metaFontPx}px Inter, system-ui, sans-serif`;
      ctx.fillText('Libre', centerX, y + cellSize - 16);
    } else if (approvedClaims.length === 1) {
      const cl = approvedClaims[0];
      const p = playersById.get(cl.playerId);
      const tLabel = formatClaimTime(cl.at, room.settings.timeDisplayMode, roundStartedAt, nowMs);
      ctx.fillStyle = textColor;
      ctx.font = `700 ${metaFontPx}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'left';
      ctx.fillText((p?.pseudo ?? 'Joueur').slice(0, 12), x + 12, y + cellSize - 16);
      ctx.textAlign = 'right';
      ctx.fillText(tLabel, x + cellSize - 12, y + cellSize - 16);
    } else if (approvedClaims.length > 1) {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.fillRect(x, y + cellSize - 32, cellSize, 32);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${Math.max(11, metaFontPx - 1)}px Inter, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      const summary = approvedClaims
        .slice(0, 2)
        .map((cl) => playersById.get(cl.playerId)?.pseudo ?? 'Joueur')
        .join(', ');
      const suffix = approvedClaims.length > 2 ? ` +${approvedClaims.length - 2}` : '';
      ctx.fillText(`${summary}${suffix}`, centerX, y + cellSize - 16);
    }

    ctx.restore();

    // Bordure de case (dorée si motif gagnant)
    drawRoundedRect(ctx, x, y, cellSize, cellSize, 18);
    ctx.lineWidth = isWin ? 5 : 2;
    ctx.strokeStyle = isWin ? '#F59E0B' : '#CBD5E1';
    ctx.stroke();
  }

  // Pied de page : top 4 du classement
  const footerTop = gridTop + gridHeight + 28;
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 22px Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('Classement final', padding, footerTop);

  const ranked = [...room.players]
    .filter((p) => !p.excluded)
    .map((p) => ({
      player: p,
      score: scoring.scoresByPlayer.get(p.id),
    }))
    .sort((a, b) => (b.score?.points ?? 0) - (a.score?.points ?? 0))
    .slice(0, 4);

  let cursorX = padding;
  const rowY = footerTop + 38;
  for (const item of ranked) {
    ctx.fillStyle = item.player.color;
    ctx.beginPath();
    ctx.arc(cursorX + 9, rowY + 11, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#1E293B';
    ctx.font = '600 19px Inter, system-ui, sans-serif';
    const label = `${item.player.pseudo} · ${item.score?.points ?? 0} pts`;
    ctx.fillText(label, cursorX + 26, rowY);
    cursorX += Math.min(280, ctx.measureText(label).width + 58);
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Impossible de générer l’image PNG.'));
      },
      'image/png',
      1
    );
  });
}
