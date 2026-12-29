/** What a new chat starts with: Cascade picks the skill for each message, or none (the server's AUTO_SKILL). */
export const DEFAULT_SKILL = 'auto';

/** No skill: what a chat had before there was a choice, and still has when none was saved with it. */
export const NO_SKILL = 'general';

/** Whether a chat's skill is one the user picked, and so is worth a chip in the message box. */
export const isPickedSkill = (id: string): boolean => !!id && id !== DEFAULT_SKILL && id !== NO_SKILL;
