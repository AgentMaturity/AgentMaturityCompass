// Work in a folder of the person. The launcher checks the folder (own-folder.sh). Only the chooser and the list of the
// last five name one, never a page or a link.
static NSString * const AMCFolderKey = @"AMCFolder"; // the open folder; nothing for My Workspace
static NSString * const AMCRecentKey = @"AMCRecentFolders";

// The newest first, each folder once, five at most.
static NSArray<NSString *> *AMCRecent(NSArray *kept, NSString *path) {
  NSMutableArray *list = [NSMutableArray array];
  if (path) [list addObject:path];
  for (id old in kept)
    if ([old isKindOfClass:NSString.class] && [old hasPrefix:@"/"] && ![list containsObject:old] && list.count < 5) [list addObject:old];
  return list;
}

// The words before running work is stopped. Nothing while no agent works, or while nothing would be stopped.
static NSString *AMCLeaveQuestion(BOOL runs, NSNumber *working, NSString *what) {
  if (!runs || (working && working.integerValue < 1)) return nil;
  NSString *now = !working ? @"AMC could not check whether an agent is working in this folder." : working.integerValue == 1 ?
    @"1 agent is working in this folder." : [NSString stringWithFormat:@"%@ agents are working in this folder.", working];
  return [NSString stringWithFormat:@"%@ %@ stops AMC here.", now, what];
}

@implementation AMCStudioDelegate (Folders)
// Overridden by tests. YES for the second button; the first one always keeps things as they are.
- (BOOL)ask:(NSString *)question detail:(NSString *)detail stay:(NSString *)stay go:(NSString *)go {
  NSAlert *alert = [NSAlert new];
  alert.messageText = question;
  alert.informativeText = detail;
  [alert addButtonWithTitle:stay];
  [alert addButtonWithTitle:go];
  return [alert runModal] == NSAlertSecondButtonReturn;
}

- (BOOL)mayLeave:(NSString *)what {
  NSString *words = AMCLeaveQuestion(self.studioURL && [self.mode isEqual:@"workspace"] && !self.folderStays, self.working, what);
  return !words || [self ask:@"Stop AMC here?" detail:words stay:@"Stay Here" go:@"Stop and Open"];
}

#ifdef AMC_PREVIEW
- (void)readFolder {}
- (BOOL)mayOpen:(NSString *)path info:(NSDictionary *)info { return YES; }
- (void)addFoldersTo:(NSMenu *)menu {}
- (void)fillRecent {}
- (void)openWorkspace:(id)sender { [self retry:sender]; }
#else
- (void)readFolder {
  NSString *kept = [self.choices stringForKey:AMCFolderKey];
  self.folder = [kept hasPrefix:@"/"] ? kept : nil;
}

- (void)addFoldersTo:(NSMenu *)menu {
  [menu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Open Folder…" action:@selector(chooseFolder:) key:@"o" to:menu];
  self.recentMenu = [[NSMenu alloc] initWithTitle:@"Open Recent"];
  [menu addItemWithTitle:@"Open Recent" action:nil keyEquivalent:@""].submenu = self.recentMenu;
  [self addItem:@"My Workspace" action:@selector(openWorkspace:) key:@"" to:menu];
  [self addItem:@"Show Folder in Finder" action:@selector(showFolder:) key:@"" to:menu];
  [self fillRecent];
}

- (void)fillRecent {
  [self.recentMenu removeAllItems];
  for (NSString *path in AMCRecent([self.choices arrayForKey:AMCRecentKey], nil))
    [self addItem:path.stringByAbbreviatingWithTildeInPath action:@selector(openRecent:) key:@"" to:self.recentMenu].representedObject = path;
  if (self.recentMenu.numberOfItems) [self.recentMenu addItem:NSMenuItem.separatorItem];
  [self addItem:@"Clear Menu" action:@selector(clearRecent:) key:@"" to:self.recentMenu];
}

- (void)clearRecent:(id)sender {
  [self.choices removeObjectForKey:AMCRecentKey];
  [self fillRecent];
}

- (void)chooseFolder:(id)sender {
  if (self.busy || self.terminating || self.window.attachedSheet) return;
  [self openAMC:nil];
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.canChooseDirectories = YES;
  panel.canChooseFiles = NO;
  panel.canCreateDirectories = YES;
  panel.message = @"Choose the folder of your project. AMC keeps its chats and records there.";
  panel.prompt = @"Open";
  [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse choice) {
    if (choice != NSModalResponseOK) return;
    // The sheet must be gone before the next question.
    dispatch_async(dispatch_get_main_queue(), ^{ [self enterFolder:panel.URL.path]; });
  }];
}

- (void)openRecent:(NSMenuItem *)item { [self enterFolder:item.representedObject]; }
- (void)openWorkspace:(id)sender { [self enterFolder:nil]; }
- (void)showFolder:(id)sender { [NSWorkspace.sharedWorkspace openURL:[NSURL fileURLWithPath:self.workspaceDir isDirectory:YES]]; }

// A folder without records of this Mac gets a question first, when it is chosen and when the app starts in it.
- (BOOL)mayOpen:(NSString *)path info:(NSDictionary *)info {
  NSString *state = info[@"AMC_FOLDER_NEW"]; // 1: no .amc there. records: one that this Mac did not make (own-folder.sh)
  return !state || [self ask:[NSString stringWithFormat:@"Open “%@” in AMC?", path.lastPathComponent] detail:[state isEqual:@"1"] ?
    @"AMC keeps the records of this folder inside it, in a folder named .amc." :
    @"This folder has records that this Mac did not make. Did somebody else give it to you? Then do not open it here. Did you rename or move it? Give it its old name and place first."
    stay:@"Cancel" go:@"Open"];
}

// Nil is My Workspace. First the launcher checks the new folder, then a person answers, and only then AMC stops here.
- (void)enterFolder:(NSString *)chosen {
  if (self.busy || self.terminating || self.window.attachedSheet) return;
  [self openAMC:nil];
  char real[PATH_MAX];
  // The launcher and the Keychain know a folder by its path without links.
  NSString *path = chosen && realpath(chosen.fileSystemRepresentation, real) ? @(real) : chosen;
  NSString *old = self.folder;
  if ((path == old || [path isEqual:old]) && self.studioURL && [self.mode isEqual:@"workspace"]) return;
  self.busy = YES;
  NSMutableDictionary<NSString *, NSString *> *info = [NSMutableDictionary dictionary];
  self.folder = path;
  [self runLauncher:@"info" onLine:^(NSString *key, NSString *value) { info[key] = value; } done:^(int status) {
    if (self.terminating) { self.busy = NO; return; }
    if (status != 0) {
      self.busy = NO;
      [self tell:@"AMC did not open this folder" detail:info[@"AMC_ERROR"] ?: @"AMC could not check this folder. Try again."];
      return;
    }
    if (![self mayOpen:path info:info]) { self.busy = NO; [self refreshStatus]; return; }
    [self countWorkThen:^{
      if (self.terminating || ![self mayLeave:@"Opening another folder"] || self.terminating) { self.busy = NO; [self refreshStatus]; return; }
      [self leaveFor:path info:info];
    }];
  }];
  // The launcher has its surroundings now. Until everybody agreed, this is still the old folder.
  self.folder = old;
}

- (void)leaveFor:(NSString *)path info:(NSDictionary *)info {
  [self showProgress:@"Stopping the local server"];
  [self forgetWaiting];
  __block NSString *failure = nil;
  [self runLauncher:@"leave" onLine:^(NSString *key, NSString *value) { if ([key isEqual:@"AMC_ERROR"]) failure = value; } done:^(int status) {
    self.busy = NO;
    if (self.terminating) return;
    self.studioURL = nil;
    self.mode = @"workspace";
    if (status != 0) {
      [self showProblem:failure ?: @"AMC could not confirm that Studio stopped. Check the launcher log before starting again." action:@"Retry"];
      return;
    }
    self.startedStudio = self.folderStays = NO;
    self.startedInstance = self.recorder = nil;
    WKBackForwardList *pages = self.webView.backForwardList;
    self.leftPages = [[pages.backList arrayByAddingObjectsFromArray:pages.currentItem ? @[pages.currentItem] : @[]]
      arrayByAddingObjectsFromArray:pages.forwardList];
    self.folder = path;
    self.info = info;
    self.setupDone = [info[@"AMC_SETUP_DONE"] isEqual:@"1"];
    if (path) {
      [self.choices setObject:path forKey:AMCFolderKey];
      [self.choices setObject:AMCRecent([self.choices arrayForKey:AMCRecentKey], path) forKey:AMCRecentKey];
    } else [self.choices removeObjectForKey:AMCFolderKey];
    [self fillRecent];
    [self showFirstRun];
  }];
}
#endif
@end
