import { Delete02Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Link } from '@tanstack/react-router';
import { cn } from 'cn';
import { PersonAvatar } from '@/components/PersonAvatar';
import {
  Attachment,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
  AttachmentTrigger
} from '@/components/ui/attachment';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import { MessageContent, MessageHeader, Message as MessageLine } from '@/components/ui/message';
import { FileIcon } from '@/features/file/FileIcon';
import { formatMoment, formatTime } from '@/lib/format';
import type { Message } from './conversations';
import { conversationText } from './text';

/**
 * One message of a conversation. Who sent it is a person, and it is shown as theirs: their avatar and their name,
 * for the person looking on as for anyone else. One that an agent sent for them says so after the name, with the
 * API key it was sent through: an agent has no face of its own here, since many people have agents and a key's
 * name is whatever its person called it.
 * mine says that the message is the person's own: what they typed, and what an agent sent with a key of theirs.
 * It is at the right, in the colour of what is theirs; what anyone else sent is at the left.
 * head says that the message begins a run, and is shown with who sent it and when. nameOf names a member that is
 * mentioned. onDelete is there when the person may delete the message.
 * A file the message points at opens beside the conversation, where it is read next to what is said about it.
 */
export function MessageRow({
  spaceId,
  conversationId,
  message,
  head,
  mine,
  nameOf,
  onDelete
}: {
  spaceId: string;
  conversationId: string;
  message: Message;
  head: boolean;
  mine: boolean;
  nameOf: (userId: string) => string;
  onDelete: (() => void) | undefined;
}) {
  const { user, apiKey } = message;
  const deleted = message.deletedAt !== null;
  const time = (
    <time dateTime={message.createdAt} title={formatMoment(message.createdAt)} className="font-normal tabular-nums">
      {formatTime(message.createdAt)}
    </time>
  );

  return (
    <MessageLine align={mine ? 'end' : 'start'} className={cn('group/row', head ? 'pt-4' : 'pt-1')}>
      {/* At the left of what others sent; the line of the person's own is turned round, and has it at the right */}
      <div className="flex w-8 shrink-0 justify-center pt-5">
        {head && <PersonAvatar id={user.id} name={user.name} />}
      </div>

      <MessageContent className="gap-1">
        {head && (
          <MessageHeader
            className="gap-1.5"
            title={apiKey ? conversationText.viaKey(user.name, apiKey.name) : undefined}
          >
            {/* The person first and in the ink: where there is no room for both, it is the key that is cut */}
            <span className="min-w-0 truncate">
              <span className="text-foreground">{user.name}</span>
              {apiKey && (
                <>
                  <span aria-hidden="true" className="px-1.5 text-muted-foreground/50">
                    ·
                  </span>
                  {apiKey.name}
                </>
              )}
            </span>
            {time}
          </MessageHeader>
        )}

        <div className={cn('flex max-w-full min-w-0 items-center gap-1', mine && 'flex-row-reverse')}>
          {deleted ? (
            <Bubble variant="outline">
              <BubbleContent className="text-muted-foreground italic">{conversationText.deletedMessage}</BubbleContent>
            </Bubble>
          ) : (
            <Bubble variant={mine ? 'default' : 'muted'} className="max-w-[min(80%,40rem)]">
              <BubbleContent className="whitespace-pre-wrap">
                {message.mentionedUserIds.length > 0 && (
                  <span className={cn('block font-semibold', !mine && 'text-primary')}>
                    {message.mentionedUserIds.map((userId) => conversationText.at(nameOf(userId))).join(' ')}
                  </span>
                )}
                {message.text}
              </BubbleContent>
            </Bubble>
          )}
          {onDelete && !deleted && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={conversationText.deleteMessage}
              title={conversationText.deleteMessage}
              onClick={onDelete}
              className="shrink-0 text-muted-foreground group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
            >
              <HugeiconsIcon icon={Delete02Icon} strokeWidth={2} />
            </Button>
          )}
        </div>

        {message.files.length > 0 && (
          <ul className={cn('flex max-w-full min-w-0 flex-wrap gap-1.5', mine && 'justify-end')}>
            {message.files.map(({ id, file }) => (
              <li key={id} className="max-w-full min-w-0">
                {file ? (
                  <Attachment size="xs" className="min-w-0">
                    <AttachmentMedia>
                      <FileIcon name={file.name} folder={file.kind === 'folder'} />
                    </AttachmentMedia>
                    <AttachmentContent className="pr-1.5">
                      <AttachmentTitle title={file.path}>{file.name}</AttachmentTitle>
                    </AttachmentContent>
                    <AttachmentTrigger
                      aria-label={conversationText.openFile(file.name)}
                      render={
                        <Link
                          to="/spaces/$spaceId/conversations/$conversationId"
                          params={{ spaceId, conversationId }}
                          search={{ file: id }}
                        />
                      }
                    />
                  </Attachment>
                ) : (
                  // It was put in the trash, or deleted for good: the message still says it pointed at something
                  <Attachment size="xs" state="idle" className="min-w-0">
                    <AttachmentMedia>
                      <FileIcon name="" />
                    </AttachmentMedia>
                    <AttachmentContent className="pr-1.5 text-muted-foreground italic">
                      {conversationText.fileGone}
                    </AttachmentContent>
                  </Attachment>
                )}
              </li>
            ))}
          </ul>
        )}
      </MessageContent>
    </MessageLine>
  );
}
