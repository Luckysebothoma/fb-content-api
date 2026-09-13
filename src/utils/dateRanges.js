function toIsoDate(d) {
  return d.toISOString().slice(0, 10);
}

/**
 * Given a period ('daily'|'weekly'|'monthly') and an anchor date, returns
 * the inclusive [start, end] ISO date range containing that anchor.
 * Weekly = Monday-Sunday.
 */
function buildPeriodRange(period, anchorDate) {
  const anchor = new Date(anchorDate);

  if (period === 'daily') {
    const iso = toIsoDate(anchor);
    return { start: iso, end: iso };
  }

  if (period === 'weekly') {
    const day = anchor.getDay(); // 0=Sun..6=Sat
    const diffToMonday = (day + 6) % 7;
    const start = new Date(anchor);
    start.setDate(anchor.getDate() - diffToMonday);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: toIsoDate(start), end: toIsoDate(end) };
  }

  if (period === 'monthly') {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    return { start: toIsoDate(start), end: toIsoDate(end) };
  }

  throw new Error(`Unknown period "${period}"`);
}

module.exports = { buildPeriodRange, toIsoDate };
