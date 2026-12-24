// The questions, warnings and the printing of a page. A browser has them built in, a Mac app has to give them to its pages.
static NSString * const AMCPrintMessage = @"amcPrint";

@implementation AMCStudioDelegate (PageDialogs)
// Only a page of AMC itself, in a window that a person sees, and one sheet at a time.
- (BOOL)mayShow:(WKFrameInfo *)frame from:(WKWebView *)webView {
  NSWindow *window = [self windowOf:webView];
  return window && frame.isMainFrame && [self isConsoleURL:frame.request.URL] && [self isConsoleURL:webView.URL] &&
    window.visible && !window.attachedSheet && !self.terminating;
}

// Tests answer in place of the person.
- (void)showSheet:(NSAlert *)alert on:(NSWindow *)window done:(void (^)(NSModalResponse))done { [alert beginSheetModalForWindow:window completionHandler:done]; }

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))done {
  if (![self mayShow:frame from:webView]) { done(); return; }
  NSAlert *alert = [NSAlert new];
  alert.messageText = message;
  [alert addButtonWithTitle:@"OK"];
  [self showSheet:alert on:[self windowOf:webView] done:^(NSModalResponse choice) { done(); }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))done {
  if (![self mayShow:frame from:webView]) { done(NO); return; }
  NSAlert *alert = [NSAlert new];
  alert.messageText = message;
  [alert addButtonWithTitle:@"No"];
  [alert addButtonWithTitle:@"Yes"];
  [self showSheet:alert on:[self windowOf:webView] done:^(NSModalResponse choice) { done(choice == NSAlertSecondButtonReturn); }];
}

// WebKit has no public way to hear print(). So the page's own print() asks the app.
- (void)hearPrint:(WKWebViewConfiguration *)configuration {
  WKUserContentController *pages = configuration.userContentController;
  [pages addUserScript:[[WKUserScript alloc] initWithSource:@"window.print = () => { webkit.messageHandlers.amcPrint.postMessage(null); };"
    injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
  [pages addScriptMessageHandler:self name:AMCPrintMessage];
}

- (void)userContentController:(WKUserContentController *)pages didReceiveScriptMessage:(WKScriptMessage *)message {
  if ([message.name isEqual:AMCPrintMessage] && [self mayShow:message.frameInfo from:message.webView]) [self print:message.webView];
}

- (NSPrintOperation *)printOperationOf:(WKWebView *)page {
  NSPrintInfo *info = [NSPrintInfo.sharedPrintInfo copy];
  info.verticallyCentered = NO;
  NSPrintOperation *print = [page printOperationWithPrintInfo:info];
  print.view.frame = page.bounds; // without a size the paper stays empty
  return print;
}

- (void)print:(WKWebView *)page {
  NSWindow *window = [self windowOf:page];
  if ([self pageReadyIn:window] && window.visible)
    [[self printOperationOf:page] runOperationModalForWindow:window delegate:nil didRunSelector:NULL contextInfo:NULL];
}
- (void)printPage:(id)sender { [self print:self.frontPage]; }
@end
