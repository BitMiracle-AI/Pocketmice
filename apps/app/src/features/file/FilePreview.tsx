import { ArrowExpand01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { failureOfThrown } from '@pocketmice/client/api';
import { DOWNLOAD_URL_SECONDS, getFileDownloadUrl, getFileOfficeView } from '@pocketmice/contract/domains/file';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { Rows } from '@/components/Rows';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { serverInfoQuery } from '@/features/auth/serverInfo';
import { useCurrentSpace } from '@/features/space/CurrentSpaceProvider';
import { ApiFailure, call, thrownText } from '@/lib/api';
import { formatSize } from '@/lib/format';
import { FileIcon } from './FileIcon';
import type { DriveFile } from './files';
import { OfficeEditor, type OfficeView } from './OfficeEditor';
import {
  dataAddressOf,
  isMarkdown,
  isPdf,
  languageOf,
  type Preview,
  previewOf,
  separatorOf,
  TEXT_PREVIEW_BYTES,
  textOf
} from './preview';
import { rowsOf } from './rows';
import { fileText } from './text';
import { type ZipList, zipListOf } from './zip';

// What a file holds, shown where the file is picked: the start of a text, a picture, a PDF, a video or a sound, an
// Office document, or the list of what a ZIP archive holds (preview.ts says which). It is shown twice: small, in a
// box beside what else is known of the file, and large, in a dialog.
// The box is kept cheap: a text is plain there, and nothing is fetched for it of a PDF, a video, a sound, an
// Office document or an archive. Large, a text is coloured as the language its name says, one written in Markdown
// is laid out as the document it is, one that is a table (a CSV) as a table, a PDF is read in the reader the
// browser has, a video or a sound is played by the player it has, an Office document is shown by the document
// server, and what an archive holds is listed.
// The page asks the api where the bytes are (getFileDownloadUrl), and they are fetched there, from the storage:
// by the page, for what it draws itself, and by the player, a part at a time, for what is played. Of an Office
// document the page fetches nothing: it asks the api what to hand the document server (getFileOfficeView), which
// fetches the document itself.

/** How long the bytes of a preview nobody is looking at are kept, in milliseconds */
const KEPT_FOR_MS = 60_000;

/**
 * Asks the api where the bytes of one version of a file are. Whether the person may read the file is settled
 * here, by the api. The address it answers with works for a few minutes: one is asked for when something is to
 * be fetched, and none is kept for a later time.
 */
async function addressOf(spaceId: string, fileId: string, versionId: string): Promise<string> {
  const asked = await call(getFileDownloadUrl, { spaceId, fileId, versionId });
  if (!asked.ok) throw new ApiFailure<'NOT_FOUND'>(asked.code, asked.message);
  return asked.data.url;
}

/**
 * The bytes of one version of a file: its first bytes, or all of it when bytes is null.
 * They are kept under the version and not under the space, as the answers of the operations are: a version never
 * changes, so what was read of one stays right whatever happens in the space, and is not fetched again each time
 * something there changes.
 */
function contentQuery(spaceId: string, fileId: string, versionId: string, bytes: number | null) {
  return queryOptions<ArrayBuffer, ApiFailure<'NOT_FOUND'>>({
    queryKey: ['fileContent', versionId, bytes],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: KEPT_FOR_MS,
    queryFn: ({ signal }) =>
      fetchContent(spaceId, fileId, versionId, bytes === null ? null : { first: 0, last: bytes - 1 }, signal)
  });
}

/**
 * Fetches bytes of one version of a file from the storage: from first to last, both counted, or all of it when
 * part is null. The api is asked where they are each time.
 */
async function fetchContent(
  spaceId: string,
  fileId: string,
  versionId: string,
  part: { first: number; last: number } | null,
  signal: AbortSignal
): Promise<ArrayBuffer> {
  const address = await addressOf(spaceId, fileId, versionId);
  let response: Response;
  try {
    // The address is the storage's, and holding it is all the storage asks: nothing of the person goes along
    response = await fetch(address, {
      headers: part === null ? undefined : { range: `bytes=${part.first}-${part.last}` },
      signal
    });
    if (response.ok) return await response.arrayBuffer();
  } catch (thrown) {
    const failure = failureOfThrown(thrown, 'the preview');
    throw new ApiFailure<'NOT_FOUND'>(failure.code, failure.message);
  }
  // What a storage answers a refusal with is its own, and not an error of the api
  throw new ApiFailure<'NOT_FOUND'>('BAD_RESPONSE', `The storage answered the preview with status ${response.status}.`);
}

/**
 * What one version of a ZIP archive holds, or null when it is no ZIP (zip.ts): read from the end of the file, and
 * from one more part of it when the archive holds many things. Kept under the version, as the bytes are.
 */
function archiveQuery(spaceId: string, fileId: string, versionId: string, size: number) {
  return queryOptions<ZipList | null, ApiFailure<'NOT_FOUND'>>({
    queryKey: ['fileArchive', versionId],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: KEPT_FOR_MS,
    queryFn: ({ signal }) =>
      zipListOf(size, (first, last) => fetchContent(spaceId, fileId, versionId, { first, last }, signal))
  });
}

/**
 * The address a player plays one version of a file from. It is kept only while a player shows it: an address
 * works for a few minutes, so the one of an earlier look at the file is of no use to the next.
 */
function playedFromQuery(spaceId: string, fileId: string, versionId: string) {
  return queryOptions<string, ApiFailure<'NOT_FOUND'>>({
    queryKey: ['filePlayedFrom', versionId],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    queryFn: () => addressOf(spaceId, fileId, versionId)
  });
}

/**
 * What the document server is handed to show one version of a file. It is kept only while the document is shown:
 * it is opened within a few minutes or not at all, so the one of an earlier look at the file is of no use to the
 * next. And it is kept under the version, as the bytes are, and not under the space: what happens in the space
 * does not have it asked for again, which would make the document that is open be opened anew.
 */
function officeViewQuery(spaceId: string, fileId: string, versionId: string) {
  return queryOptions<OfficeView, ApiFailure<'NOT_FOUND'>>({
    queryKey: ['fileOfficeView', versionId],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    queryFn: async () => {
      const asked = await call(getFileOfficeView, { spaceId, fileId, versionId });
      if (!asked.ok) throw new ApiFailure<'NOT_FOUND'>(asked.code, asked.message);
      return asked.data;
    }
  });
}

/**
 * Whether an address the api answered with at answeredAt (as the cache tells it, dataUpdatedAt) is past its time,
 * or close to it.
 * - Both times are read off the clock that tells the time of day, which goes on while the machine sleeps. The
 *   clock a page has of its own (performance.now) stands still then in most browsers: by it, a player found
 *   again the next morning would have an address a minute old.
 * - The last tenth of its time is not counted on: an address is a little older than the answer it came in, and
 *   the clocks of the api, which signs it, and of the storage, which reads it, need not agree.
 */
const isSpent = (answeredAt: number) => Date.now() - answeredAt >= DOWNLOAD_URL_SECONDS * 1000 * 0.9;

// What colours code and lays a document out is fetched when a text is first shown large, and not with the page:
// it is several times the size of everything else the pane of a file needs.
const Code = lazy(() => import('@/components/Code').then((module) => ({ default: module.Code })));
const Markdown = lazy(() => import('@/components/Markdown').then((module) => ({ default: module.Markdown })));

/**
 * The preview of a file as it is now: a box of one shape whatever the file is, and, when there is something to
 * show, a button that shows it large: in a dialog that is the whole window but for a margin, where the content
 * has all the room the name of the file leaves.
 */
export function FilePreview({ file }: { file: DriveFile }) {
  const [large, setLarge] = useState(false);
  // Until the server has said whether it shows Office documents, one is taken for what the page does not draw
  const office = useQuery(serverInfoQuery).data?.officePreview === true;
  const version = file.version;
  if (!version) return null;
  const preview = previewOf(file.name, version.size, office);

  return (
    <>
      <AspectRatio ratio={4 / 3} className="overflow-hidden rounded-2xl bg-muted">
        {preview.kind === 'none' ? (
          <Quiet>
            <FileIcon name={file.name} className="size-10" />
            {fileText[NONE[preview.why]]}
          </Quiet>
        ) : (
          <>
            {preview.kind === 'text' || preview.kind === 'image' ? (
              <Small file={file} versionId={version.id} preview={preview} className="size-full" />
            ) : (
              <Quiet>
                <FileIcon name={file.name} className="size-10" />
                {fileText[LARGE_ONLY[preview.kind]]}
              </Quiet>
            )}
            <Button
              variant="secondary"
              size="icon-sm"
              className="absolute top-2 right-2"
              aria-label={fileText.previewOpen}
              title={fileText.previewOpen}
              onClick={() => setLarge(true)}
            >
              <HugeiconsIcon icon={ArrowExpand01Icon} strokeWidth={2} />
            </Button>
          </>
        )}
      </AspectRatio>

      <Dialog open={large} onOpenChange={setLarge}>
        <DialogContent className="flex h-[calc(100dvh-2rem)] flex-col sm:max-w-[calc(100%-2rem)]">
          <DialogHeader>
            <DialogTitle className="pr-10 leading-normal break-words">{file.name}</DialogTitle>
            {preview.kind === 'text' && preview.cut && (
              <DialogDescription>{fileText.previewCut(formatSize(TEXT_PREVIEW_BYTES))}</DialogDescription>
            )}
          </DialogHeader>
          {large && preview.kind !== 'none' && (
            // The dialog is a column, and this is what the name leaves of it. A column gives its content its own
            // width; the grid a dialog is otherwise grows as wide as a table of many columns, out of the window
            <div className="min-h-0 flex-1">
              <Large file={file} versionId={version.id} size={version.size} preview={preview} className="size-full" />
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The sentence for a file that is not shown, by why it is not */
const NONE = { kind: 'noPreview', large: 'previewTooLarge', empty: 'previewEmpty' } as const;

/** The sentence in the small box of what is shown only large, by what it is */
const LARGE_ONLY = {
  pdf: 'previewRead',
  office: 'previewRead',
  media: 'previewMedia',
  zip: 'previewList'
} as const;

/** What a preview says in place of the content: that it is on its way, that there is none, that it failed */
function Quiet({ children }: { children: ReactNode }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-3 p-4 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** A box of the size className gives that says the content is on its way */
function Waiting({ className }: { className: string }) {
  return (
    <div className={className}>
      <Quiet>
        <Spinner />
      </Quiet>
    </div>
  );
}

/** A box of the size className gives that says, in place of the content of the file, why it is not shown */
function Failed({ file, className, children }: { file: DriveFile; className: string; children: ReactNode }) {
  return (
    <div className={className}>
      <Quiet>
        <FileIcon name={file.name} className="size-10" />
        <span role="alert">{children}</span>
      </Quiet>
    </div>
  );
}

/** What can be shown of a file: every way of showing one but none */
type Shown = Exclude<Preview, { kind: 'none' }>;

/**
 * What the page draws from the first bytes of a file, or from all of them: not what a player plays, what the
 * document server shows, or the list of an archive
 */
type Drawn = Exclude<Shown, { kind: 'media' | 'office' | 'zip' }>;

/**
 * The bytes a preview is drawn from, in a box of the size className gives: while they are on their way the box
 * says so, when they could not be had it says why, and once they are here it holds what draw makes of them.
 */
function Fetched({
  file,
  versionId,
  preview,
  className,
  draw
}: {
  file: DriveFile;
  versionId: string;
  preview: Drawn;
  className: string;
  draw: (bytes: ArrayBuffer) => ReactNode;
}) {
  const space = useCurrentSpace();
  const content = useQuery(contentQuery(space.id, file.id, versionId, preview.kind === 'text' ? preview.bytes : null));

  if (content.isPending) return <Waiting className={className} />;
  if (content.isError) {
    return (
      <Failed file={file} className={className}>
        {thrownText(content.error)}
      </Failed>
    );
  }
  return draw(content.data);
}

/** The content in the small box: a text as it is, a picture. Nothing else is fetched for the box */
function Small({
  file,
  versionId,
  preview,
  className
}: {
  file: DriveFile;
  versionId: string;
  preview: Exclude<Drawn, { kind: 'pdf' }>;
  className: string;
}) {
  return (
    <Fetched
      file={file}
      versionId={versionId}
      preview={preview}
      className={className}
      draw={(bytes) =>
        preview.kind === 'image' ? (
          <Picture bytes={bytes} preview={preview} name={file.name} className={className} />
        ) : (
          <pre
            className={cn(
              'overflow-auto p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap select-text',
              className
            )}
          >
            {textOf(bytes, preview.cut)}
          </pre>
        )
      }
    />
  );
}

/**
 * The content shown large, in a box of the size className gives. A text written in Markdown is laid out as the
 * document it is, and one that is a table as a table, each with its text as it is written one tab away; any other
 * text is coloured as the language its name says. A picture, a PDF, what is played and an Office document are on
 * a ground of their own. What an archive holds is a table.
 */
function Large({
  file,
  versionId,
  size,
  preview,
  className
}: {
  file: DriveFile;
  versionId: string;
  /** How many bytes the version is */
  size: number;
  preview: Shown;
  className: string;
}) {
  // Another version is another thing to play: the player begins anew for it
  if (preview.kind === 'media') {
    return <Player key={versionId} file={file} versionId={versionId} preview={preview} className={className} />;
  }
  // And another version is another document
  if (preview.kind === 'office') {
    return <Office key={versionId} file={file} versionId={versionId} className={className} />;
  }
  if (preview.kind === 'zip') return <Archive file={file} versionId={versionId} size={size} className={className} />;
  return (
    <Fetched
      file={file}
      versionId={versionId}
      preview={preview}
      className={className}
      draw={(bytes) => {
        if (preview.kind === 'image') {
          return (
            <div className={cn('overflow-hidden rounded-2xl bg-muted', className)}>
              <Picture bytes={bytes} preview={preview} name={file.name} className="size-full" />
            </div>
          );
        }
        if (preview.kind === 'pdf') {
          return (
            <div className={cn('overflow-hidden rounded-2xl bg-muted', className)}>
              <Pdf bytes={bytes} file={file} className="size-full" />
            </div>
          );
        }
        const text = textOf(bytes, preview.cut);
        const waiting = <Waiting className="size-full" />;
        const separator = separatorOf(file.name);
        if (separator !== null) {
          return (
            <TwoWays
              laidOut={fileText.previewTable}
              first={<Rows rows={rowsOf(text, separator, preview.cut)} className="size-full" />}
              source={
                <Suspense fallback={waiting}>
                  <Code text={text} language={null} className="size-full" />
                </Suspense>
              }
              className={className}
            />
          );
        }
        if (isMarkdown(file.name)) {
          return (
            <TwoWays
              laidOut={fileText.previewDocument}
              first={
                <Suspense fallback={waiting}>
                  {/* The box scrolls; the document in it is a column no wider than its lines read well at */}
                  <div className="size-full overflow-auto">
                    <Markdown text={text} className="mx-auto max-w-4xl px-1 py-2" />
                  </div>
                </Suspense>
              }
              source={
                <Suspense fallback={waiting}>
                  <Code text={text} language="markdown" className="size-full" />
                </Suspense>
              }
              className={className}
            />
          );
        }
        return (
          <Suspense fallback={<Waiting className={className} />}>
            <Code text={text} language={languageOf(file.name)} className={className} />
          </Suspense>
        );
      }}
    />
  );
}

/**
 * A text shown two ways, a tab each, in a box of the size className gives: first laid out as what it is written
 * to be, under the name laidOut, and then as it is written. Each way has what the tabs leave of the box
 */
function TwoWays({
  laidOut,
  first,
  source,
  className
}: {
  laidOut: string;
  first: ReactNode;
  source: ReactNode;
  className: string;
}) {
  return (
    <Tabs defaultValue="laidOut" className={className}>
      <TabsList>
        <TabsTrigger value="laidOut">{laidOut}</TabsTrigger>
        <TabsTrigger value="source">{fileText.previewSource}</TabsTrigger>
      </TabsList>
      <TabsContent value="laidOut" className="min-h-0">
        {first}
      </TabsContent>
      <TabsContent value="source" className="min-h-0">
        {source}
      </TabsContent>
    </Tabs>
  );
}

/**
 * A PDF, in the reader the browser has for one: its pages, its search, its links. The browser is told the bytes
 * are a PDF, so they have to be one: bytes that do not begin as a PDF does are not handed to it.
 */
function Pdf({ bytes, file, className }: { bytes: ArrayBuffer; file: DriveFile; className: string }) {
  const [address, setAddress] = useState<string | null>(null);
  const pdf = isPdf(bytes);
  useEffect(() => {
    if (!pdf) return;
    const made = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    setAddress(made);
    return () => URL.revokeObjectURL(made);
  }, [bytes, pdf]);

  if (!pdf) {
    return (
      <Failed file={file} className={className}>
        {fileText.previewNotPdf}
      </Failed>
    );
  }
  return address && <iframe src={address} title={file.name} className={cn('border-0', className)} />;
}

/**
 * What a ZIP archive holds, as a table: each thing with its path in the archive, a folder with a / at its end,
 * and a file with how large it is unpacked. Nothing is unpacked, and nothing in the archive is opened from here:
 * the list says what a download would bring. Of an archive that holds more than is read of its list, the first
 * are listed, and a line over the table says so.
 */
function Archive({
  file,
  versionId,
  size,
  className
}: {
  file: DriveFile;
  versionId: string;
  size: number;
  className: string;
}) {
  const space = useCurrentSpace();
  const list = useQuery(archiveQuery(space.id, file.id, versionId, size));

  if (list.isPending) return <Waiting className={className} />;
  if (list.isError || list.data === null || list.data.entries.length === 0) {
    return (
      <Failed file={file} className={className}>
        {list.isError ? thrownText(list.error) : list.data === null ? fileText.previewNotZip : fileText.previewZipEmpty}
      </Failed>
    );
  }
  const { entries, of } = list.data;
  const rows = [
    [fileText.name, fileText.size],
    ...entries.map((entry) => (entry.folder ? [`${entry.name}/`, ''] : [entry.name, formatSize(entry.size)]))
  ];
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {entries.length < of && (
        <p className="text-sm text-muted-foreground">{fileText.previewZipCut(entries.length, of)}</p>
      )}
      <Rows rows={rows} className="min-h-0 flex-1" />
    </div>
  );
}

/**
 * An Office document, shown by the document server (OfficeEditor.tsx), read only. The api is asked what to hand
 * it each time a document is shown large: who may see the file is settled then, as for a download.
 * A document the document server cannot show (it is larger than it fetches, it is not what its name says, it
 * cannot be converted), and a document server that cannot be reached, end the same way: the page says that the
 * document cannot be shown here. Opening the file large again tries again, and it is downloaded as any file is.
 */
function Office({ file, versionId, className }: { file: DriveFile; versionId: string; className: string }) {
  const space = useCurrentSpace();
  const view = useQuery(officeViewQuery(space.id, file.id, versionId));
  const [failed, setFailed] = useState(false);

  if (view.isPending) return <Waiting className={className} />;
  if (view.isError || failed) {
    return (
      <Failed file={file} className={className}>
        {view.isError ? thrownText(view.error) : fileText.previewNotShown}
      </Failed>
    );
  }
  return (
    <div className={cn('overflow-hidden rounded-2xl bg-muted', className)}>
      <OfficeEditor view={view.data} className="size-full" onFailed={() => setFailed(true)} />
    </div>
  );
}

/**
 * A video or a sound, played by the player the browser has. The player fetches from the storage itself, at the
 * address the api answered with, a part at a time as the playing needs it: the page holds nothing of the file.
 * - The player is told what the file is by the type its name stands for (preview.ts): the storage says of every
 *   object that it is bytes of no particular kind, and a browser that goes by what it is told (Safari's, for
 *   some kinds) would not play it.
 * - An address works for a few minutes, and playing may take longer. Fetching from one whose time is up, a player
 *   gives up (Chrome), gives up and then tries what it was given once more (Firefox), or waits without end
 *   (Safari's). So when the player gives up, or has nothing to go on playing with, and its address is past its
 *   time, the api is asked for another, and the playing goes on from where it was, at the speed it had.
 * - A player that gives up while its address still works is taken to have a file it cannot play, and the page
 *   says so. One that lost its connection ends the same way: opening the file large again tries again.
 */
function Player({
  file,
  versionId,
  preview,
  className
}: {
  file: DriveFile;
  versionId: string;
  preview: Extract<Preview, { kind: 'media' }>;
  className: string;
}) {
  const space = useCurrentSpace();
  const from = useQuery(playedFromQuery(space.id, file.id, versionId));
  const player = useRef<HTMLMediaElement | null>(null);
  /** Where the playing was, and whether it was going, when another address was asked for: taken up once it is here */
  const left = useRef<{ at: number; playing: boolean } | null>(null);
  const [unplayable, setUnplayable] = useState(false);
  const answeredAt = from.dataUpdatedAt;

  // A player reads where to fetch from when it is made, and again only when told to: when another address,
  // asked for because the playing had stopped, is here
  useEffect(() => {
    const element = player.current;
    if (!answeredAt || !left.current || !element) return;
    // Told to read again, a player goes back to the speed it began at: the speed it has is made that one
    element.defaultPlaybackRate = element.playbackRate;
    element.load();
  }, [answeredAt]);

  if (from.isPending) return <Waiting className={className} />;
  if (from.isError) {
    return (
      <Failed file={file} className={className}>
        {thrownText(from.error)}
      </Failed>
    );
  }
  if (unplayable) {
    return (
      <Failed file={file} className={className}>
        {fileText.previewNotPlayable}
      </Failed>
    );
  }

  /** Asks for another address when the one in use is past its time, and says whether it did */
  const askAgain = (): boolean => {
    const element = player.current;
    if (!element || !isSpent(answeredAt)) return false;
    // A player may say that it waits and then that it gave up: the place is the one of the first time, since by
    // the second the playing may have been set back to its start
    left.current ??= { at: element.currentTime, playing: !element.paused };
    void from.refetch({ cancelRefetch: false });
    return true;
  };
  /** The player gave up: on what it was playing, or on playing what it was given at all */
  const gaveUp = () => {
    if (!askAgain()) setUnplayable(true);
  };
  const playing = {
    ref: (element: HTMLMediaElement | null) => {
      player.current = element;
    },
    controls: true,
    preload: 'metadata',
    onWaiting: () => {
      askAgain();
    },
    // Said by the player of what it was playing, and by its source when the player can play nothing of what is
    // there: React hands what the source says on to the player
    onError: gaveUp,
    onLoadedMetadata: () => {
      const element = player.current;
      const place = left.current;
      if (!element || !place) return;
      left.current = null;
      element.currentTime = place.at;
      // A browser may refuse to start what the person did not start themselves: the player then stands at the
      // place, and they start it
      if (place.playing) element.play().catch(() => undefined);
    }
  } as const;
  const source = <source src={from.data} type={preview.type} />;

  if (preview.as === 'audio') {
    return (
      <div
        className={cn(
          'flex flex-col items-center justify-center gap-6 rounded-2xl bg-muted p-6 text-muted-foreground',
          className
        )}
      >
        <FileIcon name={file.name} className="size-10" />
        <audio {...playing} className="w-full max-w-xl">
          {source}
        </audio>
      </div>
    );
  }
  return (
    <div className={cn('overflow-hidden rounded-2xl bg-muted', className)}>
      <video {...playing} playsInline className="size-full bg-black">
        {source}
      </video>
    </div>
  );
}

/**
 * A picture drawn from its bytes. The browser is told what they are by the type the name of the file stands for:
 * the storage hands every content out as plain bytes. One that can carry a script is drawn from a data: address,
 * and the others from an address of the bytes the page holds (see Preview).
 */
function Picture({
  bytes,
  preview,
  name,
  className
}: {
  bytes: ArrayBuffer;
  preview: Extract<Preview, { kind: 'image' }>;
  name: string;
  className: string;
}) {
  const { type, scripted } = preview;
  const [address, setAddress] = useState<string | null>(null);
  useEffect(() => {
    if (scripted) {
      setAddress(dataAddressOf(bytes, type));
      return;
    }
    const made = URL.createObjectURL(new Blob([bytes], { type }));
    setAddress(made);
    return () => URL.revokeObjectURL(made);
  }, [bytes, type, scripted]);
  return address && <img src={address} alt={name} className={cn('object-contain', className)} />;
}
