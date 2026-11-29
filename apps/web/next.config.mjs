/** @type {import('next').NextConfig} */
export default { output: process.env.DOCKER_BUILD ? "standalone" : undefined, poweredByHeader: false };
