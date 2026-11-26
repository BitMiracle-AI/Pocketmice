import { Key01Icon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';

/**
 * An API key, in the list of a person's keys: a key, in the violet that is a key's and nothing else's.
 * It does not stand for what an agent wrote or said through the key: that is shown as its person's, with the name
 * of the key after theirs (features/conversation/MessageRow.tsx, features/file/WrittenBy.tsx).
 */
export function KeyMark() {
  return (
    <Avatar aria-hidden="true">
      <AvatarFallback className="bg-agent text-agent-foreground">
        <HugeiconsIcon icon={Key01Icon} strokeWidth={2} className="size-[55%]" />
      </AvatarFallback>
    </Avatar>
  );
}
