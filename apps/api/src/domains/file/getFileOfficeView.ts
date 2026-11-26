import { DOWNLOAD_URL_SECONDS, getFileOfficeView as definition } from '@pocketmice/contract/domains/file';
import type { Db } from '@pocketmice/db';
import type { OnlyOffice } from '../../external/office/onlyOffice.ts';
import type { FileStorage } from '../../external/storage/fileStorage.ts';
import { ApiError, implement } from '../../http/operation.ts';
import { contentToRead } from './findFile.ts';

// What the document server is told of a version of a file, so that it shows it: where its bytes are, which is an
// address of the storage as getFileDownloadUrl makes one, and what names them, which is the id of the version. A
// version never changes, so what the document server keeps under that id stays right, and it fetches and converts
// a version once for everybody who looks at it.
// Who may see the document is decided here, as it is for a download: the document server opens what is signed
// here to whoever hands it over, for as long as the address works.
// Which files are Office documents is not decided here: the document server goes by the end of the name, and says
// so when it cannot show one. The page asks only for what it takes for one (preview.ts of the web app).

export function getFileOfficeView({
  db,
  storage,
  office
}: {
  db: Db;
  storage: FileStorage;
  office: OnlyOffice | null;
}) {
  return implement(definition, async ({ input }) => {
    if (!office) throw new ApiError('NOT_FOUND', 'This server has no document server: it shows no Office documents.');
    const { row, version } = await contentToRead(db, input);
    const url = await storage.downloadUrl(version.id, { saveAs: row.name, seconds: DOWNLOAD_URL_SECONDS });
    // The end of the name, or the whole of a name that has no dot: the document server knows no such kind of file
    const fileType = row.name.slice(row.name.lastIndexOf('.') + 1).toLowerCase();
    return {
      serverUrl: office.url,
      config: office.view({ fileType, key: version.id, title: row.name, url }, DOWNLOAD_URL_SECONDS)
    };
  });
}
