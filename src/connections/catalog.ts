// Bundled by desktop and CLI as well as the server. No secrets or runtime imports.
export const WORK_SERVICES = [
  {
    id: 'google-drive', brand: 'Google', name: 'Google Drive', kind: 'file',
    scope: 'https://www.googleapis.com/auth/drive.file',
    url: 'https://www.googleapis.com/drive/v3/files', docsUrl: 'https://developers.google.com/workspace/drive/api/guides/api-specific-auth',
    tool: 'read_selected_file',
    description: 'Read one selected text file or Google Doc. Google also grants edits to selected files. Cascade exposes reads only.',
  },
  {
    id: 'google-calendar', brand: 'Google', name: 'Google Calendar', kind: 'calendar',
    scope: 'https://www.googleapis.com/auth/calendar.freebusy',
    url: 'https://www.googleapis.com/calendar/v3/freeBusy', docsUrl: 'https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query',
    tool: 'busy_times', description: 'Check busy times in your primary calendar for up to seven days. No event details.',
  },
  {
    id: 'onedrive', brand: 'Microsoft', name: 'OneDrive', kind: 'file',
    scope: 'https://graph.microsoft.com/Files.Read',
    url: 'https://graph.microsoft.com/v1.0/me/drive', docsUrl: 'https://learn.microsoft.com/graph/api/driveitem-get-content',
    tool: 'read_selected_file',
    description: 'Microsoft grants access to your files. Cascade can read the one text file you select.',
  },
  {
    id: 'outlook-calendar', brand: 'Microsoft', name: 'Outlook Calendar', kind: 'calendar',
    scope: 'https://graph.microsoft.com/Calendars.ReadBasic',
    url: 'https://graph.microsoft.com/v1.0/me/calendarView', docsUrl: 'https://learn.microsoft.com/graph/api/calendar-list-calendarview',
    tool: 'busy_times', description: 'Check busy times in your default calendar for up to seven days. Cascade returns only time ranges.',
  },
  {
    id: 'gemini-oauth', brand: 'Google', name: 'Gemini', kind: 'model',
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    description: 'Google requests Cloud Platform access. Check Gemini models in a dedicated test project. Generation can incur charges.',
  },
  {
    id: 'azure-openai', brand: 'Microsoft', name: 'Azure OpenAI', kind: 'model',
    scope: 'https://cognitiveservices.azure.com/.default',
    description: 'Check the resource’s model catalog with Microsoft Entra. Requires Azure OpenAI access. Generation can incur charges.',
  },
] as const;
export type WorkService = typeof WORK_SERVICES[number];
export type WorkId = WorkService['id'];
export type WorkApp = Exclude<WorkService, { kind: 'model' }>;

export function workService(name: string | null | undefined) {
  return WORK_SERVICES.find(s => s.id === name);
}
export function workApp(preset: string | null | undefined): WorkApp | undefined {
  return WORK_SERVICES.find((s): s is WorkApp => s.kind !== 'model' && s.id + '-read' === preset);
}
