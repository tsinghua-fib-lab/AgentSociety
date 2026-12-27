import { randomBytes, scrypt } from 'node:crypto';
import type { Memento } from 'vscode';

export const ONBOARDING_KEYS = {
  hasCompletedInitialSetup: 'configPage.hasCompletedInitialSetup',
  configEntryTitleBarHintShown: 'projectStructure.configEntryTitleBarHintShown',
  firstSetupGuideShown: 'extension.firstSetupGuideShown',
  /** Last successful default-LLM connectivity check for this workspace. */
  defaultLlmValidation: 'configPage.defaultLlmValidation',
} as const;

export async function validationDigest(input: string, salt = randomBytes(16).toString('hex')): Promise<string> {
  const digest = await new Promise<Buffer>((resolve, reject) => {
    scrypt(input, salt, 32, (error, key) => error ? reject(error) : resolve(key));
  });
  return salt + '.' + digest.toString('hex');
}

export async function hasValidatedModel(state: Memento, input: string): Promise<boolean> {
  const key = ONBOARDING_KEYS.defaultLlmValidation;
  const cached = state.get<unknown>(key);
  if (cached === undefined) { return false; }
  if (typeof cached !== 'string' || !/^[0-9a-f]{32}\.[0-9a-f]{64}$/.test(cached)) {
    // Older versions stored the whole connection (including the API key).
    await state.update(key, undefined);
    return false;
  }
  return cached === await validationDigest(input, cached.split('.')[0]);
}
