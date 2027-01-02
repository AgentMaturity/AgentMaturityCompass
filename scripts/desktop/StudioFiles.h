// Files that a page asks for, and files that a page saves. The person chooses each one in a panel of macOS, or opens a case file
// (.amcaudit) in the Finder. That one goes to the checker, which reads it on this Mac.
static NSURL *AMCFileToCheck; // waits until the checker stands there
static NSURL *AMCFileInHand;  // the app presses the file box of the checker right now, and this is its answer

// One case file, and not a folder with such a name.
static BOOL AMCIsCaseFile(NSURL *file) {
  NSNumber *plain = nil;
  return file.isFileURL && [file.pathExtension.lowercaseString isEqual:@"amcaudit"] &&
    [file getResourceValue:&plain forKey:NSURLIsRegularFileKey error:nil] && plain.boolValue;
}

@implementation AMCStudioDelegate (Files)
- (BOOL)isChecker:(NSURL *)page { return [self isConsoleURL:page] && [page.path isEqual:[@"/console/" stringByAppendingString:AMCCheckPage]]; }

// A double-click in the Finder, a file on the Dock icon, or File, Check a File.
- (void)openCaseFiles:(NSArray<NSURL *> *)files {
  if (files.count > 1) [self tell:@"AMC checks one file at a time." detail:@"Open these files one after the other."];
  else if (!AMCIsCaseFile(files.firstObject))
    [self tell:@"AMC does not know this file." detail:@"AMC opens case files. Their names end in .amcaudit. To check a saved run, choose File, Check a File."];
  else [self checkFile:files.firstObject];
}
- (void)chooseCaseFile:(id)sender {
  if (!self.pageReady) return;
  [self openAMC:nil];
  [self chooseFilesForCheck:YES multiple:NO on:self.window completion:^(NSArray<NSURL *> *files) {
    // The sheet must be gone before the page opens.
    if (files.count) dispatch_async(dispatch_get_main_queue(), ^{ [self checkFile:files.firstObject]; });
  }];
}
- (void)checkFile:(NSURL *)file {
  if ([self.mode isEqual:@"demo"]) { [self tell:@"The demo checks no files." detail:@"Choose Studio, Open My Workspace. Then open the file again."]; return; }
  [self goTo:AMCCheckPage words:nil];
  AMCFileToCheck = file;
}

// The checker stands there now. desktopCheck (menu.js) presses its file box, WebKit asks for a file, and this one goes in. Nothing is
// said about the file before the person has typed the code.
- (void)giveFileToChecker {
  if (!AMCFileToCheck || !self.pageReady || self.webView.loading || ![self isChecker:self.webView.URL]) return;
  AMCFileInHand = AMCFileToCheck;
  AMCFileToCheck = nil;
  [self.window makeFirstResponder:self.webView];
  [self runScript:@"return desktopCheck(expected);" with:@{} done:^(id pressed) {
    if (AMCFileInHand) [self tell:@"AMC could not put this file into the checker." detail:@"Choose it on this page yourself."];
    AMCFileInHand = nil;
  }];
}

// WebKit on macOS requires its delegate to offer the chooser. The page itself says which files it takes and how many;
// only the checker, which reads one saved file on this Mac, gets a shorter list here.
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple on:(NSWindow *)window completion:(void (^)(NSArray<NSURL *> *))finish {
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.canChooseDirectories = NO;
  panel.canChooseFiles = YES;
  panel.allowsMultipleSelection = multiple;
  panel.canCreateDirectories = NO;
  if (check) {
    NSMutableArray<UTType *> *types = [@[UTTypeJSON, UTTypePlainText, UTTypeGZIP] mutableCopy];
    UTType *caseFile = [UTType typeWithFilenameExtension:@"amcaudit"];
    if (caseFile) [types addObject:caseFile];
    panel.allowedContentTypes = types;
  }
  panel.message = check ? @"Choose the saved file to check on this Mac." :
    @"Choose what to add. Nothing is sent before you send it.";
  [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
    finish(result == NSModalResponseOK ? panel.URLs : nil);
  }];
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
  initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))finish {
  NSURL *page = webView.URL;
  NSWindow *window = [self windowOf:webView];
  if (!window || !frame.isMainFrame || ![self isConsoleURL:page] ||
      parameters.allowsDirectories || window.attachedSheet != nil) {
    finish(nil);
    return;
  }
  BOOL check = [self isChecker:page];
  if (check && AMCFileInHand && webView == self.webView) {
    NSURL *file = AMCFileInHand;
    AMCFileInHand = nil;
    finish(@[file]);
    return;
  }
  [self chooseFilesForCheck:check multiple:(!check && parameters.allowsMultipleSelection) on:window completion:^(NSArray<NSURL *> *files) {
    // The chat gets its own address while the panel is open. The files still belong to it, but never to another page.
    NSURL *here = webView.URL;
    finish([self windowOf:webView] && [self isConsoleURL:here] && [here.port isEqual:page.port] && [here.path isEqual:page.path] ? files : nil);
  }];
}

// Saving is always a user choice. Only a local Studio export or AMC's offline checker can prompt for a destination.
- (BOOL)isEvidenceURL:(NSURL *)url {
  if ([url.scheme isEqualToString:@"blob"]) {
    return [self isConsoleURL:[NSURL URLWithString:[url.absoluteString substringFromIndex:5]]];
  }
  return [self isConsoleURL:url] && !url.query && !url.fragment && [url.path isEqualToString:@"/console/assets/check-evidence.html"];
}

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
  download.delegate = self;
}

- (void)download:(WKDownload *)download willPerformHTTPRedirection:(NSHTTPURLResponse *)response newRequest:(NSURLRequest *)request decisionHandler:(void (^)(WKDownloadRedirectPolicy))decisionHandler {
  decisionHandler(WKDownloadRedirectPolicyCancel);
}

- (void)refuseFileFrom:(WKWebView *)page {
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"AMC did not save this file";
  alert.informativeText = @"The Mac app saves text, tables, Word, PDF, zip and AMC files. Open this page in your browser to save it.";
  [alert addButtonWithTitle:@"OK"];
  [alert addButtonWithTitle:@"Open in Browser"];
  [alert beginSheetModalForWindow:[self windowOf:page] completionHandler:^(NSModalResponse choice) {
    if (choice == NSAlertSecondButtonReturn && [self isConsoleURL:page.URL]) [self openOutside:page.URL];
  }];
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response suggestedFilename:(NSString *)filename completionHandler:(void (^)(NSURL *))finish {
  NSWindow *window = [self windowOf:download.webView];
  if (!window || ![self isConsoleURL:download.webView.URL] || ![self isEvidenceURL:response.URL] || window.attachedSheet != nil) {
    finish(nil);
    return;
  }
  NSString *name = [response.URL.scheme isEqualToString:@"blob"] ? AMCBlobFilename(filename) : @"Check AMC evidence.html";
  if (name == nil) { finish(nil); [self refuseFileFrom:download.webView]; return; }
  NSSavePanel *panel = [NSSavePanel savePanel];
  panel.nameFieldStringValue = name;
  panel.message = @"Choose a new file. AMC keeps existing files unchanged.";
  [panel beginSheetModalForWindow:window completionHandler:^(NSModalResponse result) {
    NSURL *target = panel.URL;
    if (result != NSModalResponseOK || !target.isFileURL) { finish(nil); return; }
    if (![target.pathExtension.lowercaseString isEqualToString:name.pathExtension] || [[NSFileManager defaultManager] fileExistsAtPath:target.path]) {
      finish(nil);
      [self tell:@"Choose a new file name" detail:@"Try again with a new name and the original file extension."];
      return;
    }
    finish(target);
  }];
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
  if (error.code != NSURLErrorCancelled) [self tell:@"Could not save the file" detail:@"Try again in a folder where you can save new files."];
}
@end
