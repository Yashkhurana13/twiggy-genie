import { main } from './run';
main(process.argv.slice(2), true).catch(() => { console.error('Attack run stopped. Check options, API access and the resume file.'); process.exitCode = 1; });
