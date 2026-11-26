import { getServerInfo } from '@pocketmice/contract/domains/server';
import { readQuery } from '@/lib/api';

/**
 * Which server this is, and with it what differs from one server to the next. How people sign in to it: with a
 * code sent to their address, or with a password; a server has one of the two and never both, so the sign-in page
 * asks before it shows a form. And whether it shows Office documents, which the preview of a file asks.
 */
export const serverInfoQuery = readQuery(getServerInfo, {});
