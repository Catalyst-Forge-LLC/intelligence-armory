/* Starts the app's own Node and hands over to it. Node moves itself to the
 * background and this ends, so opening the app again always brings up a page. */
#include <libgen.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char **argv) {
  char raw[PATH_MAX], self[PATH_MAX], node[PATH_MAX + 32], script[PATH_MAX + 48];
  uint32_t size = sizeof raw;
  if (_NSGetExecutablePath(raw, &size) != 0 || !realpath(raw, self)) return 1;
  const char *contents = dirname(dirname(self));
  snprintf(node, sizeof node, "%s/Resources/node", contents);
  snprintf(script, sizeof script, "%s/Resources/app/dist/main.js", contents);
  char **args = calloc((size_t)argc + 5, sizeof *args);
  if (!args) return 1;
  int n = 0;
  args[n++] = node;
  args[n++] = script;
  args[n++] = "app";
  args[n++] = "--detach";
  for (int i = 1; i < argc; i++) args[n++] = argv[i];
  execv(node, args);
  perror("Intelligence Armory");
  return 1;
}
