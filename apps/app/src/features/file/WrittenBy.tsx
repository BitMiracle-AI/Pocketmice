import { PersonAvatar } from '@/components/PersonAvatar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { DriveFile } from './files';
import { fileText } from './text';

/**
 * Who wrote a version of a file: a person, shown as that person. One that an agent wrote for them says so after
 * the name, with the API key it wrote through, the way a message does (features/conversation/MessageRow.tsx).
 */
export function WrittenBy({ version }: { version: NonNullable<DriveFile['version']> }) {
  const { user, apiKey } = version;

  if (!apiKey) {
    return (
      <span className="flex min-w-0 items-center gap-2">
        <PersonAvatar id={user.id} name={user.name} size="sm" />
        <span className="truncate">{user.name}</span>
      </span>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="flex max-w-full min-w-0 cursor-default items-center gap-2 rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
          />
        }
      >
        <PersonAvatar id={user.id} name={user.name} size="sm" />
        {/* The person first: where there is no room for both, it is the key that is cut */}
        <span className="truncate">
          {user.name}
          <span aria-hidden="true" className="px-1.5 text-muted-foreground/50">
            ·
          </span>
          <span className="text-muted-foreground">{apiKey.name}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{fileText.viaKey(user.name, apiKey.name)}</TooltipContent>
    </Tooltip>
  );
}
