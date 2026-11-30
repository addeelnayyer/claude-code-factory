import { describe, expect, test } from "bun:test";
import { githubRepoKey } from "../src/server/github/remote-url.ts";

describe("githubRepoKey", () => {
  test.each([
    "https://github.com/octo/web",
    "https://github.com/octo/web.git",
    "https://github.com/octo/web/",
    "https://github.com/Octo/Web.GIT",
    "https://octocat@github.com/octo/web.git",
    "https://x-access-token:secret@github.com/octo/web",
    "http://github.com/octo/web",
    "git@github.com:octo/web.git",
    "git@github.com:octo/web",
    "git@GitHub.com:Octo/Web.git",
    "ssh://git@github.com/octo/web.git",
    "ssh://git@github.com/octo/web",
    "ssh://git@github.com:22/octo/web.git",
    "git://github.com/octo/web.git",
  ])("recognizes %s as octo/web", url => {
    expect(githubRepoKey(url)).toBe("octo/web");
  });

  test.each([
    "https://gitlab.com/octo/web",
    "https://github.example.com/octo/web",
    "https://dev.azure.com/contoso/Web/_git/web-app",
    "git@ssh.dev.azure.com:v3/contoso/Web/web-app",
    "https://github.com/octo",
    "https://github.com/octo/web/tree/main",
    "https://github.com/octo/.git",
    "/Users/me/repos/web",
    "../web",
    "not a url",
    "",
  ])("doesn't recognize %s", url => {
    expect(githubRepoKey(url)).toBeNull();
  });
});
