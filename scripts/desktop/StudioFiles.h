// Files that a page asks for, and files that a page saves. The person chooses each one in a panel of macOS.
@implementation AMCStudioDelegate (Files)
// WebKit on macOS requires its delegate to offer the chooser. The page itself says which files it takes and how many;
// only the checker, which reads one saved file on this Mac, gets a shorter list here.
- (void)chooseFilesForCheck:(BOOL)check multiple:(BOOL)multiple completion:(void (^)(NSArray<NSURL *> *))finish {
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
  [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
    finish(result == NSModalResponseOK ? panel.URLs : nil);
  }];
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
  initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))finish {
  NSURL *page = webView.URL;
  if (webView != self.webView || !frame.isMainFrame || ![self isConsoleURL:page] ||
      parameters.allowsDirectories || self.window.attachedSheet != nil) {
    finish(nil);
    return;
  }
  BOOL check = [page.path isEqualToString:@"/console/assets/desktop-check.html"];
  [self chooseFilesForCheck:check multiple:(!check && parameters.allowsMultipleSelection) completion:^(NSArray<NSURL *> *files) {
    // The chat gets its own address while the panel is open. The files still belong to it, but never to another page.
    NSURL *here = webView.URL;
    finish(webView == self.webView && [self isConsoleURL:here] && [here.port isEqual:page.port] && [here.path isEqual:page.path] ? files : nil);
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

- (void)refuseFile {
  NSAlert *alert = [NSAlert new];
  alert.messageText = @"AMC did not save this file";
  alert.informativeText = @"The Mac app saves text, tables, PDF, zip and AMC files. Open this page in your browser to save it.";
  [alert addButtonWithTitle:@"OK"];
  [alert addButtonWithTitle:@"Open in Browser"];
  [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse choice) {
    if (choice == NSAlertSecondButtonReturn) [self openInBrowser:nil];
  }];
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response suggestedFilename:(NSString *)filename completionHandler:(void (^)(NSURL *))finish {
  if (![self isConsoleURL:self.webView.URL] || ![self isEvidenceURL:response.URL] || self.window.attachedSheet != nil) {
    finish(nil);
    return;
  }
  NSString *name = [response.URL.scheme isEqualToString:@"blob"] ? AMCBlobFilename(filename) : @"Check AMC evidence.html";
  if (name == nil) { finish(nil); [self refuseFile]; return; }
  NSSavePanel *panel = [NSSavePanel savePanel];
  panel.nameFieldStringValue = name;
  panel.message = @"Choose a new file. AMC keeps existing files unchanged.";
  [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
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
