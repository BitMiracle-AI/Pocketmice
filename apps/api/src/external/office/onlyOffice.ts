import { createHmac } from 'node:crypto';

/**
 * The document server: a server of ONLYOFFICE Docs, which shows Office documents (those of Word, Excel and
 * PowerPoint, and their like) in a web page. It is a service of its own beside the api (apps/onlyoffice). It knows
 * nothing of files, versions or spaces: it is told of a document as an address to fetch the bytes from and a key
 * that names those bytes, and it shows the document in a frame it serves itself.
 * The api never calls it, and it never calls the api. What goes between the two is carried by a page: the api
 * answers the page with what the editor of the document server is made with (view), the page loads the script of
 * the document server and hands that over, and the document server fetches the bytes from where it says.
 * The two share one secret. What a page hands over is signed with it, and the document server opens nothing that
 * is not: with its check off, whoever reaches it has it fetch and convert any address (tried), so it is a
 * converter for the world; and a key alone would open what it has kept of a document.
 * A document is only shown, never changed: nothing is saved, so the document server has nothing to send back.
 */
export interface OnlyOffice {
  /** The address of the document server as a browser reaches it, with no slash at its end: its script is there */
  readonly url: string;
  /**
   * What the editor of the document server is made with to show this document, signed, and good for this many
   * seconds from now: the document server opens it until then, and a document that is open stays so after.
   */
  view: (document: OfficeDocument, seconds: number) => OfficeView;
}

export interface OnlyOfficeOptions {
  /** The address of the document server as a browser reaches it, scheme included */
  url: string;
  /** The secret the document server checks a signature with: its JWT_SECRET */
  secret: string;
}

/** A document, as the document server is told of it */
export interface OfficeDocument {
  /** What kind of file it is, as the end of a name says it, without the dot (docx): the document server goes by it */
  fileType: string;
  /**
   * What names these bytes, and no others. The document server fetches and converts a document once for a key,
   * and shows what it kept to everybody who comes with the same one: bytes that changed under a key they had
   * would not be seen. At most 128 characters, of letters, digits and - . _ =
   */
  key: string;
  /** What the document is called, where the document server shows a name */
  title: string;
  /** Where the document server fetches the bytes from, with a GET and nothing of its own: no sign-in, no key */
  url: string;
}

/**
 * What the editor of the document server is made with (the configuration of its DocEditor), as far as it decides
 * which bytes are shown and what may be done with them: that part is signed here.
 * How the editor looks (its language, whether it is laid out for a phone) is not in it: the page adds that, and the
 * document server takes it unsigned. A page that hands over another document, or more that may be done with it,
 * than the signature says is refused.
 */
export interface OfficeView {
  document: OfficeDocument & { permissions: Record<string, boolean> };
  editorConfig: { mode: 'view' };
  /** The signature: document and editorConfig above and the time it is good until, as a JSON Web Token */
  token: string;
}

/**
 * What may be done with a document that is shown: it is read, copied out of, and printed. download is the
 * document server's own, of what it made of the document: the file itself is downloaded from the storage, as it is.
 */
const READ_ONLY = {
  edit: false,
  comment: false,
  review: false,
  chat: false,
  protect: false,
  download: false,
  print: true,
  copy: true
};

/**
 * A JSON Web Token signed with HS256, which is the one way the document server reads one. Written out here: it is
 * these lines, and a dependency less.
 */
function sign(payload: object, secret: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(payload)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

export function createOnlyOffice(options: OnlyOfficeOptions): OnlyOffice {
  return {
    url: options.url.replace(/\/+$/, ''),
    view: (document, seconds) => {
      const signed = {
        document: { ...document, permissions: READ_ONLY },
        editorConfig: { mode: 'view' as const }
      };
      const exp = Math.floor(Date.now() / 1000) + seconds;
      return { ...signed, token: sign({ ...signed, exp }, options.secret) };
    }
  };
}
