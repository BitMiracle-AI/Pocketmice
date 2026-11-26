import { DOWNLOAD_URL_SECONDS, getFileDownloadUrl as definition } from '@pocketmice/contract/domains/file';
import type { Db } from '@pocketmice/db';
import type { FileStorage } from '../../external/storage/fileStorage.ts';
import { implement } from '../../http/operation.ts';
import { contentToRead } from './findFile.ts';

// Who may read the file is decided here, when the address is made, and not when it is fetched: the storage lets in
// whoever holds an address, until its time is up. So an address is short-lived, and someone taken out of the space
// reads on with one they hold for no longer than that.

export function getFileDownloadUrl({ db, storage }: { db: Db; storage: FileStorage }) {
  return implement(definition, async ({ input }) => {
    const { row, version } = await contentToRead(db, input);
    // An object is named after the version whose content it is. It is saved under the name the file has now,
    // whichever version of it is asked for
    const url = await storage.downloadUrl(version.id, { saveAs: row.name, seconds: DOWNLOAD_URL_SECONDS });
    return { url, version };
  });
}
