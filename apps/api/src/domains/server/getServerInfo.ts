import { getServerInfo as definition } from '@pocketmice/contract/domains/server';
import type { OnlyOffice } from '../../external/office/onlyOffice.ts';
import { implement } from '../../http/operation.ts';
import type { SignIn } from '../auth/auth.ts';

export function getServerInfo({
  version,
  signIn,
  office
}: {
  version: string;
  signIn: SignIn;
  office: OnlyOffice | null;
}) {
  return implement(definition, async () => ({ version, signInMethod: signIn.method, officePreview: office !== null }));
}
