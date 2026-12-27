/** Bump when the privacy notice text changes; users re-consent on a new version. */
export const PRIVACY_NOTICE_VERSION = '2026-12-v1';

export const RETENTION = {
  messageTextDays: 90,
  reportFileHours: 72,
  deletionGraceDays: 7,
} as const;
