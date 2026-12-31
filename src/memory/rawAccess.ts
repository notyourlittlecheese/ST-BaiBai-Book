import type { STMessage } from '@/st/context';

/** External hide restricts new raw-text reads, not previously recorded summaries. */
export function externallyHidden(m?: STMessage): boolean {
  return m?.is_system === true && m.extra?.bbs_hidden !== true;
}

export function readableBody(m?: STMessage): boolean {
  return !!m && !m.extra?.bbs_omit && !externallyHidden(m);
}
