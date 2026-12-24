// Help when AMC does not start: a report for somebody who helps, written without Node.js, and the lines for `amc` in the Terminal.
#import <sys/sysctl.h>

static NSString *AMCSwap(NSString *text, NSString *pattern, NSString *with) {
  NSRegularExpression *find = [NSRegularExpression regularExpressionWithPattern:pattern options:NSRegularExpressionCaseInsensitive error:nil];
  return [find stringByReplacingMatchesInString:text options:0 range:NSMakeRange(0, text.length) withTemplate:with];
}

// Takes out what opens something: links that sign in, keys, passwords. It rather takes out too much. Names of folders stay.
static NSString *AMCCleanLog(NSString *log, NSString *home) {
  NSString *out = @"[taken out]";
  NSString *text = AMCSwap(log, @"\\x1b\\[[0-9;?]*[a-z]", @""); // colors would split a key in two
  if (home.length > 1) text = AMCSwap(text, [[NSRegularExpression escapedPatternForString:home] stringByAppendingString:@"(?![\\p{L}\\p{N}._-])"], @"~");
  // The start of a key can be missing where the log was cut, and its end when the log stops there.
  text = AMCSwap(text, @"\\A(?:(?!-----BEGIN )[\\s\\S])*?-----END [^\\n]*", out);
  text = AMCSwap(text, @"-----BEGIN [\\s\\S]*?(?:-----END [^\\n]*|\\z)", out);
  // A name such as AMC_VAULT_PASSPHRASE, "password" or _authToken, then the rest of its line, or the next line when it ends there.
  text = AMCSwap(text, @"((?:pass(?:word|phrase|wd|code)?|secret|token|key|authorization|cookie|session|credentials?|(?:check|setup|pairing|recovery|sign-in|one-time)[ _-]?codes?)[\"']?[ \\t]*[:=]\\s*)[^\\s][^\\n]*",
    [@"$1" stringByAppendingString:out]);
  text = AMCSwap(text, @"(--?(?:password|passphrase|secret|token|key|code)[ \\t]+)[^\\n]+", [@"$1" stringByAppendingString:out]);
  text = AMCSwap(text, @"((?:start|owner)(?:=|%3d))[^\\s]+", [@"$1" stringByAppendingString:out]);
  text = AMCSwap(text, @"(//)[^\\s/]*@", [NSString stringWithFormat:@"$1%@@", out]);
  text = AMCSwap(text, @"\\b(bearer|basic)[ \\t]+[^\\s]+", [@"$1 " stringByAppendingString:out]);
  text = AMCSwap(text, @"\\b(?:sk|pk|rk)[-_][a-z0-9_-]{8,}", out);
  // Long runs of letters and digits: keys, codes and tokens without a name. A run of words has no digit.
  text = AMCSwap(text, @"(?<![a-z0-9])(?=[a-z]*[0-9])(?=[0-9]*[a-z])[a-z0-9]{20,}", out);
  return AMCSwap(text, @"(?<![a-z0-9_-])(?=[a-z_-]*[0-9])(?=[0-9_-]*[a-z])[a-z0-9_-]{32,}", out);
}

static NSString *AMCReport(NSDictionary<NSString *, NSString *> *facts, NSString *log, NSString *home) {
  NSMutableArray<NSString *> *lines = [NSMutableArray array];
  for (NSString *name in @[@"AMC", @"macOS", @"Node.js", @"Chip", @"Problem"])
    [lines addObject:[NSString stringWithFormat:@"%@: %@", name, facts[name].length ? AMCCleanLog(facts[name], home) : @"not found"]];
  [lines addObject:@""];
  // Clean first: a cut in the middle of a key would hide what it is.
  NSArray<NSString *> *all = [[AMCCleanLog(log ?: @"", home) stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet] componentsSeparatedByString:@"\n"];
  if (!log.length) [lines addObject:@"There is no log yet."];
  else {
    [lines addObject:all.count > 400 ? @"The last 400 lines of the log:" : @"The log:"];
    [lines addObjectsFromArray:all.count > 400 ? [all subarrayWithRange:NSMakeRange(all.count - 400, 400)] : all];
  }
  return [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
}

// The end of the log is enough. Nil when there is none.
static NSString *AMCLogEnd(NSString *path) {
  NSFileHandle *file = [NSFileHandle fileHandleForReadingAtPath:path];
  unsigned long long size = 0;
  const unsigned long long most = 1 << 20;
  if (!file || ![file seekToEndReturningOffset:&size error:nil] || ![file seekToOffset:size > most ? size - most : 0 error:nil]) return nil;
  NSData *data = [file readDataUpToLength:most error:nil];
  [file closeFile];
  if (data && size > most) { // from the next whole line on: half a line has lost the name in front of a password
    NSRange line = [data rangeOfData:[NSData dataWithBytes:"\n" length:1] options:0 range:NSMakeRange(0, data.length)];
    data = line.length ? [data subdataWithRange:NSMakeRange(line.location + 1, data.length - line.location - 1)] : NSData.data;
  }
  return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: [[NSString alloc] initWithData:data encoding:NSISOLatin1StringEncoding] : nil;
}

// The programs of the person keep the first place. The Terminal reads a quoted name as it is. Nil for a name that would press a key there.
static NSString *AMCTerminalLines(NSString *runtime, NSString *folder) {
  NSString *(^quoted)(NSString *) = ^(NSString *name) {
    return [NSString stringWithFormat:@"'%@'", [name stringByReplacingOccurrencesOfString:@"'" withString:@"'\\''"]];
  };
  for (NSString *name in @[runtime ?: @"", folder ?: @""])
    if (![name hasPrefix:@"/"] || [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].length) return nil;
  return [NSString stringWithFormat:@"export PATH=\"$PATH\":%@\ncd %@", quoted([runtime stringByAppendingPathComponent:@"node_modules/.bin"]), quoted(folder)];
}

@implementation AMCStudioDelegate (Report)
- (NSPasteboard *)pasteboard { return NSPasteboard.generalPasteboard; }
- (void)askWhereToSave:(NSString *)name done:(void (^)(NSURL *place))done {
  NSSavePanel *panel = [NSSavePanel savePanel];
  panel.nameFieldStringValue = name;
  [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse choice) { done(choice == NSModalResponseOK ? panel.URL : nil); }];
}

- (void)saveReport:(id)sender {
  char chip[128] = "";
  size_t size = sizeof(chip);
  sysctlbyname("machdep.cpu.brand_string", chip, &size, NULL, 0);
  NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"] ?: @"unknown";
  NSString *report = AMCReport(@{@"AMC": [NSString stringWithFormat:@"%@ %@", AMCAppName, version], @"Chip": @(chip),
    @"macOS": NSProcessInfo.processInfo.operatingSystemVersionString, @"Node.js": self.info[@"AMC_NODE"] ?: @"",
    @"Problem": self.statusLabel.stringValue}, AMCLogEnd(self.logPath), NSHomeDirectory());
  [self askWhereToSave:[AMCAppName stringByAppendingString:@" report.txt"] done:^(NSURL *place) {
    if (!place) return;
    if ([report writeToURL:place atomically:YES encoding:NSUTF8StringEncoding error:nil])
      [self tell:@"AMC saved the report" detail:@"Read the report before you send it. It holds names of folders. AMC sends it to nobody."];
    else [self tell:@"AMC could not save the report" detail:@"Choose another folder and try again."];
  }];
}

- (void)showTerminalLines:(id)sender {
  NSString *runtime = self.info[@"AMC_RUNTIME_DIR"], *amc = [runtime stringByAppendingPathComponent:@"node_modules/.bin/amc"];
  NSString *lines = AMCTerminalLines(runtime, self.workspaceDir);
  if (!amc || ![NSFileManager.defaultManager isExecutableFileAtPath:amc]) {
    [self tell:@"AMC is not installed yet" detail:@"Start AMC once. Then you can use it in the Terminal."];
    return;
  }
  if (!lines) {
    [self tell:@"The Terminal cannot open this folder" detail:@"Its name holds a sign that the Terminal reads as a key. Rename the folder and open it again."];
    return;
  }
  NSWindow *window = self.frontWindow;
  if (!window.visible) [window makeKeyAndOrderFront:nil]; // a closed window can hold no question
  NSAlert *alert = [[NSAlert alloc] init];
  alert.messageText = @"Use amc in the Terminal";
  alert.informativeText = @"Open the Terminal and paste these two lines. Then type amc. They count for that Terminal window only, and AMC changes none of your files.";
  NSTextField *text = [NSTextField wrappingLabelWithString:lines];
  text.selectable = YES;
  text.font = [NSFont monospacedSystemFontOfSize:12 weight:NSFontWeightRegular];
  text.frame = NSMakeRect(0, 0, 420, [text sizeThatFits:NSMakeSize(420, CGFLOAT_MAX)].height);
  alert.accessoryView = text;
  [alert addButtonWithTitle:@"Copy Both Lines"];
  [alert addButtonWithTitle:@"Close"];
  [self showSheet:alert on:window done:^(NSModalResponse choice) {
    if (choice != NSAlertFirstButtonReturn) return;
    [self.pasteboard clearContents];
    [self.pasteboard setString:lines forType:NSPasteboardTypeString];
  }];
}
@end
