/**
 * Threads learn who is speaking from tags such as <message from="user">. Text that others wrote
 * (a report, a pull request comment, a pasted page) must not be able to close its own tag and
 * open one of these, so they are disarmed wherever they appear inside a body.
 */
const TAG = /<(?=[\s/]*(?:message|decision|wake|pr-event|project-instructions)(?![\w-]))/gi;
const DISARMED = /&lt;(?=[\s/]*(?:message|decision|wake|pr-event|project-instructions)(?![\w-]))/gi;

export const disarmTags = (text: string): string => text.replace(TAG, "&lt;");

/** The text as it was written, for showing it to the person. */
export const rearmTags = (text: string): string => text.replace(DISARMED, "<");
