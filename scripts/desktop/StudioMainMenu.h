// The menu bar of the Mac. AppKit sends Cmd+Q, Cmd+R and the editing keys through it. Cmd+F stays free for the pages.
static NSString * const AMCPageSizeKey = @"AMCPageSize"; // percent
static NSString * const AMCKeepOnTopKey = @"AMCKeepOnTop";

// The next size of the page, in percent. Direction 0 is the actual size.
static NSInteger AMCPageSize(NSInteger now, NSInteger direction) {
  const NSInteger sizes[] = {75, 90, 100, 110, 125, 150, 175, 200}, count = sizeof(sizes) / sizeof(sizes[0]);
  if (direction > 0) { for (NSInteger i = 0; i < count; i++) if (sizes[i] > now) return sizes[i]; return sizes[count-1]; }
  if (direction < 0) { for (NSInteger i = count-1; i >= 0; i--) if (sizes[i] < now) return sizes[i]; return sizes[0]; }
  return 100;
}

@implementation AMCStudioDelegate (MainMenu)
// What a person chose for this Mac. It never leaves the preferences of the app.
- (NSUserDefaults *)choices { return NSUserDefaults.standardUserDefaults; }

// AMC runs and shows one of its pages. Nothing that needs a page works before that, or below an open question.
- (BOOL)pageReady { return [self pageReadyIn:self.window]; }
- (BOOL)pageReadyIn:(NSWindow *)window {
  return self.studioURL && (window != self.window || self.overlay.hidden) && !self.busy && !self.terminating && !window.attachedSheet &&
    [self isConsoleURL:[self pageOf:window].URL];
}

// Only pages of the workspace that is open now. The list can still hold the demo, another folder, or a sign-in at another address.
- (BOOL)canGo:(WKBackForwardListItem *)item {
  return item && ![self.leftPages containsObject:item] && [self isConsoleURL:item.URL] && [item.URL.path hasPrefix:[NSURL URLWithString:self.studioURL].path];
}

- (void)pageBack:(id)sender { if ([self canGo:self.frontPage.backForwardList.backItem]) [self.frontPage goBack]; }
- (void)pageForward:(id)sender { if ([self canGo:self.frontPage.backForwardList.forwardItem]) [self.frontPage goForward]; }

// Tags: 1 bigger, -1 smaller, 0 actual size. Kept on this Mac, for every window.
- (void)resizePage:(NSMenuItem *)sender {
  NSInteger now = lround(self.webView.pageZoom * 100);
  [self.choices setInteger:AMCPageSize(now, sender.tag) forKey:AMCPageSizeKey];
  [self restoreView];
}

- (void)keepOnTop:(id)sender {
  NSUserDefaults *defaults = self.choices;
  [defaults setBool:![defaults boolForKey:AMCKeepOnTopKey] forKey:AMCKeepOnTopKey];
  [self restoreView];
}

- (void)restoreView {
  NSUserDefaults *defaults = self.choices;
  NSInteger size = [defaults integerForKey:AMCPageSizeKey];
  for (NSWindow *window in self.allWindows) {
    [self pageOf:window].pageZoom = (size ? MAX(75, MIN(200, size)) : 100) / 100.0;
    window.level = [defaults boolForKey:AMCKeepOnTopKey] ? NSFloatingWindowLevel : NSNormalWindowLevel;
  }
  self.statusItem.visible = [[self chosen:@"window.menu-bar"] isEqual:@"on"];
}

- (BOOL)validateMenuItem:(NSMenuItem *)item {
  SEL action = item.action;
  NSWindow *front = self.frontWindow;
  WKWebView *page = [self pageOf:front];
  BOOL seen = [self pageReadyIn:front] && front.visible;
  if (action == @selector(keepOnTop:)) {
    item.state = [self.choices boolForKey:AMCKeepOnTopKey] ? NSControlStateValueOn : NSControlStateValueOff;
    return YES;
  }
  if (action == @selector(pressChoice:))
    item.state = [[self chosen:item.representedObject[0]] isEqual:item.representedObject[1]] ? NSControlStateValueOn : NSControlStateValueOff;
  if (action == @selector(newWindow:)) return self.mayOpenWindow;
  if (action == @selector(openPage:)) return [self pageReadyIn:front] && [self.mode isEqual:@"workspace"];
  if (action == @selector(chooseCaseFile:)) return [self pageReady] && [self.mode isEqual:@"workspace"];
  if (action == @selector(stopAgents:)) return [self pageReady] && [self.mode isEqual:@"workspace"] && self.accountItem.hidden && self.stopLabel.hidden;
  if (action == @selector(pageBack:)) return seen && [self canGo:page.backForwardList.backItem];
  if (action == @selector(pageForward:)) return seen && [self canGo:page.backForwardList.forwardItem];
  if (action == @selector(resizePage:)) {
    NSInteger now = lround(page.pageZoom * 100);
    return seen && AMCPageSize(now, item.tag) != now;
  }
  if (action == @selector(printPage:)) return seen;
  if (action == @selector(openInBrowser:)) return [self pageReadyIn:front];
  if (action == @selector(keepMyWork:)) return [self pageReady];
  if (action == @selector(clearRecent:)) return self.recentMenu.numberOfItems > 1;
  if (action == @selector(openWorkspace:)) item.state = self.folder ? NSControlStateValueOff : NSControlStateValueOn;
  if (action == @selector(chooseFolder:) || action == @selector(openRecent:) || action == @selector(openWorkspace:) || action == @selector(reload:) || action == @selector(showTerminalLines:) || action == @selector(switchWorkspace:) || action == @selector(stopStudio:))
    return !self.busy && !self.terminating && !self.window.attachedSheet;
  return YES;
}

- (NSMenuItem *)addPage:(NSString *)page title:(NSString *)title key:(NSString *)key to:(NSMenu *)menu {
  NSMenuItem *item = [self addItem:title action:@selector(openPage:) key:key to:menu];
  item.representedObject = page;
  return item;
}

- (NSMenu *)applicationDockMenu:(NSApplication *)sender {
  NSMenu *menu = [[NSMenu alloc] initWithTitle:@"AMC"];
  menu.autoenablesItems = NO;
  [self addPage:@"chat?chat=new" title:@"New Chat" key:@"" to:menu];
  [self addPage:@"approvals" title:@"What Needs You" key:@"" to:menu];
  [self addItem:@"Stop Every Agent" action:@selector(stopAgents:) key:@"" to:menu];
  for (NSMenuItem *item in menu.itemArray) item.enabled = [self validateMenuItem:item];
  return menu;
}

- (NSMenu *)mainMenu {
  NSMenu *mainMenu = [[NSMenu alloc] init];
  NSMenu *(^add)(NSString *) = ^NSMenu *(NSString *title) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    [[mainMenu addItemWithTitle:title action:nil keyEquivalent:@""] setSubmenu:menu];
    return menu;
  };
  NSMenu *appMenu = add(@"");
  [self addItem:[@"About " stringByAppendingString:AMCAppName] action:@selector(showAbout:) key:@"" to:appMenu];
  [appMenu addItem:NSMenuItem.separatorItem];
  [self addPage:@"settings" title:@"Settings…" key:@"," to:appMenu];
  [self addChoicesTo:appMenu];
  [appMenu addItem:NSMenuItem.separatorItem];
  NSMenu *services = [[NSMenu alloc] initWithTitle:@"Services"];
  [[appMenu addItemWithTitle:@"Services" action:nil keyEquivalent:@""] setSubmenu:services];
  [NSApp setServicesMenu:services];
  [appMenu addItem:NSMenuItem.separatorItem];
  [appMenu addItemWithTitle:[@"Hide " stringByAppendingString:AMCAppName] action:@selector(hide:) keyEquivalent:@"h"];
  [appMenu addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"].keyEquivalentModifierMask =
    NSEventModifierFlagCommand | NSEventModifierFlagOption;
  [appMenu addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
  [appMenu addItem:NSMenuItem.separatorItem];
  [appMenu addItemWithTitle:[@"Quit " stringByAppendingString:AMCAppName] action:@selector(terminate:) keyEquivalent:@"q"];

  NSMenu *fileMenu = add(@"File");
  [self addPage:@"chat?chat=new" title:@"New Chat" key:@"n" to:fileMenu];
  [self addItem:@"New Window" action:@selector(newWindow:) key:@"N" to:fileMenu];
  [self addFoldersTo:fileMenu];
  [fileMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Check a File…" action:@selector(chooseCaseFile:) key:@"" to:fileMenu];
  [fileMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Print…" action:@selector(printPage:) key:@"p" to:fileMenu];
  [fileMenu addItem:NSMenuItem.separatorItem];
  [fileMenu addItemWithTitle:@"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];

  NSMenu *editMenu = add(@"Edit");
  [editMenu addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
  [editMenu addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
  [editMenu addItem:NSMenuItem.separatorItem];
  [editMenu addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];

  NSMenu *viewMenu = add(@"View");
  [self addItem:@"Back" action:@selector(pageBack:) key:@"[" to:viewMenu];
  [self addItem:@"Forward" action:@selector(pageForward:) key:@"]" to:viewMenu];
  [viewMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Reload" action:@selector(reload:) key:@"r" to:viewMenu];
  [viewMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Bigger" action:@selector(resizePage:) key:@"+" to:viewMenu].tag = 1;
  // The plus key without Shift.
  NSMenuItem *plus = [self addItem:@"Bigger" action:@selector(resizePage:) key:@"=" to:viewMenu];
  plus.tag = 1;
  plus.hidden = YES;
  plus.allowsKeyEquivalentWhenHidden = YES;
  [self addItem:@"Smaller" action:@selector(resizePage:) key:@"-" to:viewMenu].tag = -1;
  [self addItem:@"Actual Size" action:@selector(resizePage:) key:@"0" to:viewMenu];
  [viewMenu addItem:NSMenuItem.separatorItem];
  [viewMenu addItemWithTitle:@"Enter Full Screen" action:@selector(toggleFullScreen:) keyEquivalent:@"f"].keyEquivalentModifierMask =
    NSEventModifierFlagCommand | NSEventModifierFlagControl;

  NSMenu *studioMenu = add(@"Studio");
  [self addItem:@"Open in Browser" action:@selector(openInBrowser:) key:@"O" to:studioMenu];
#ifdef AMC_PREVIEW
  [self addItem:@"Show Recorder Fingerprint" action:@selector(showRecorder:) key:@"" to:studioMenu];
#endif
  self.accountItem = [self addItem:@"Keep my work" action:@selector(keepMyWork:) key:@"" to:studioMenu];
  self.accountItem.hidden = YES;
  self.switchItem = [self addItem:@"Try the Demo" action:@selector(switchWorkspace:) key:@"" to:studioMenu];
  [studioMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Stop AMC" action:@selector(stopStudio:) key:@"" to:studioMenu];
  [self addItem:@"Show Logs" action:@selector(showLogs:) key:@"" to:studioMenu];

  NSMenu *windowMenu = add(@"Window");
  [windowMenu addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
  [windowMenu addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
  [self addItem:@"Keep on Top" action:@selector(keepOnTop:) key:@"" to:windowMenu];
  [windowMenu addItem:NSMenuItem.separatorItem];
  [windowMenu addItemWithTitle:@"Bring All to Front" action:@selector(arrangeInFront:) keyEquivalent:@""];
  [NSApp setWindowsMenu:windowMenu];

  NSMenu *helpMenu = add(@"Help");
  [self addItem:[AMCAppName stringByAppendingString:@" Help"] action:@selector(openHelp:) key:@"?" to:helpMenu];
#ifndef AMC_PREVIEW // it has settings of its own, so its amc works only inside the app
  [self addItem:@"Use amc in the Terminal…" action:@selector(showTerminalLines:) key:@"" to:helpMenu];
#endif
  [self addItem:@"Show Logs" action:@selector(showLogs:) key:@"" to:helpMenu];
  [NSApp setHelpMenu:helpMenu];
  return mainMenu;
}
@end
