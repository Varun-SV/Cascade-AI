/**
 * Links to a file of the project, as some models write them: `sandbox:/mnt/data/report.md`. That
 * place is another product's. Here they lead nowhere, while the file is in the project.
 */
const ELSEWHERE = /\]\(sandbox:\/(?:mnt\/data|workspace|home\/[\w-]+)\/([^)\s]+)\)/g;

export function plainFileLinks(answer: string): string {
  return answer.replace(ELSEWHERE, (link, file: string) => (file.split('/').includes('..') ? link : `](${file})`));
}
