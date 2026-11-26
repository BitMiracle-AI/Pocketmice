import type { getFileOfficeView } from '@pocketmice/contract/domains/file';
import type { OutputOf } from '@pocketmice/contract/operation';
import { cn } from 'cn';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useIsMobile } from '@/hooks/useIsMobile';
import { language } from '@/lib/language/language';
import type { Language } from '@/lib/language/languages';

// An Office document, shown by the document server the api names (ONLYOFFICE Docs; see getFileOfficeView in the
// contract). The page loads the script of that server and makes its editor with what the api signed. The editor
// is a frame of the document server's own address: what is in the document is drawn there, and nothing of it
// runs in this page. The page fetches nothing of the file: the document server does, from the storage.
// The script itself runs in this page, with everything the person signed in can do: whoever runs the document
// server is trusted as whoever runs these pages is. It is loaded when a document is first shown, and not before.

/** What the script of the document server puts on the page: the editor is made with it */
interface DocsApi {
  DocEditor: new (placeId: string, config: object) => { destroyEditor: () => void };
}

declare global {
  interface Window {
    DocsAPI?: DocsApi;
  }
}

/** What the answer of getFileOfficeView is: where the document server is, and what its editor is made with */
export type OfficeView = OutputOf<typeof getFileOfficeView>;

/** The languages of the pages, as the document server names them */
const EDITOR_LANGUAGES: Record<Language, string> = { en: 'en', 'zh-hans': 'zh' };

/**
 * How the editor looks, as far as this edition of the document server lets a page say: its bars as small as they
 * go, and nothing that leads away from the document (its help, its feedback, its hints at what is new). Macros
 * and plugins are off: a document is shown, and nothing it brings along is run.
 * None of this is signed: it changes nothing of which document is shown or what may be done with it.
 */
const LOOK = {
  compactHeader: true,
  toolbarHideFileName: true,
  help: false,
  feedback: false,
  features: { featuresTips: false },
  macros: false,
  plugins: false,
  anonymous: { request: false }
};

/** The script of the document server, loaded once: every document after the first finds it there */
let loading: Promise<DocsApi> | null = null;

function scriptOf(serverUrl: string): Promise<DocsApi> {
  loading ??= new Promise<DocsApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${serverUrl}/web-apps/apps/api/documents/api.js`;
    script.onload = () => {
      if (window.DocsAPI) resolve(window.DocsAPI);
      else reject(new Error(`The script at ${script.src} is not the one of a document server.`));
    };
    script.onerror = () => {
      // The next document tries again: a document server that could not be reached once is not given up on
      loading = null;
      script.remove();
      reject(new Error(`The script of the document server did not load: ${script.src}`));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * The editor of the document server, showing the document view names, in a box of the size className gives.
 * onFailed is called when the document server cannot be reached or says it cannot show the document: what is in
 * the box by then is of no use.
 */
export function OfficeEditor({
  view,
  className,
  onFailed
}: {
  view: OfficeView;
  className: string;
  onFailed: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const placeId = `office-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const phone = useIsMobile();
  /** The person asked the editor for phones for the one for a desk: this document is shown in that from then on */
  const [desk, setDesk] = useState(false);
  const failed = useEffectEvent((thrown: unknown) => {
    console.error('The document server could not show a document:', thrown);
    onFailed();
  });

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    // The editor puts a frame where this is. It is made here and not rendered: what the document server does to
    // it is not for React to undo
    const place = document.createElement('div');
    place.id = placeId;
    element.replaceChildren(place);
    // Made for a phone, the script stops the page from being pulled past its ends, as for an editor that is the
    // whole page. That is the page's own to say again once the document is closed
    const pulled = document.body.style.overscrollBehaviorY;
    let editor: { destroyEditor: () => void } | null = null;
    let gone = false;
    scriptOf(view.serverUrl).then((api) => {
      if (gone) return;
      editor = new api.DocEditor(placeId, {
        ...view.config,
        type: phone && !desk ? 'mobile' : 'desktop',
        width: '100%',
        height: '100%',
        editorConfig: { ...view.config.editorConfig, lang: EDITOR_LANGUAGES[language], customization: LOOK },
        events: {
          onError: (event: { data?: unknown }) => failed(event.data),
          // In a narrow window that is not a phone's, the editor for phones offers the one for a desk. Left to the
          // script, that is kept in what this page keeps in the browser, and the whole page is opened anew
          onSwitchEditorType: (event: { data?: { type?: unknown } }) => {
            if (event.data?.type === 'desktop') setDesk(true);
          }
        }
      });
    }, failed);
    return () => {
      gone = true;
      editor?.destroyEditor();
      element.replaceChildren();
      document.body.style.overscrollBehaviorY = pulled;
    };
  }, [view, placeId, phone, desk]);

  // Made for a phone, the frame is fixed to the window (again as for an editor that is the whole page): the box
  // is made what a fixed thing inside it is placed and sized by, so the frame fills the box and no more
  return <div ref={box} className={cn('contain-layout', className)} />;
}
