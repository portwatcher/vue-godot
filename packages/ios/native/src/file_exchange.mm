#import "file_exchange.h"

#import "accept_filter.h"

#import <PhotosUI/PhotosUI.h>

static NSString *const kReason = @"reason";

static NSError *problem(NSString *reason, NSString *message) {
	return [NSError errorWithDomain:@"vuegodot" code:0 userInfo:@{ kReason : reason, NSLocalizedDescriptionKey : message }];
}

@interface VGIFileExchange () <PHPickerViewControllerDelegate, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate>
@end

@implementation VGIFileExchange {
	VGIReport _report;
	dispatch_queue_t _worker;
	NSURL *_folder;
	/** The open request; 0 without one. */
	NSInteger _request;
	BOOL _saves;
	VGIAcceptFilter *_accept;
	long long _maxBytes;
}

- (instancetype)initWithReport:(VGIReport)report {
	if ((self = [super init])) {
		_report = [report copy];
		_worker = dispatch_queue_create("org.vuegodot.files", DISPATCH_QUEUE_SERIAL);
		NSURL *cache = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory inDomains:NSUserDomainMask].firstObject;
		NSURL *folder = [cache URLByAppendingPathComponent:@"vuegodot_files" isDirectory:YES];
		_folder = folder;
		dispatch_async(_worker, ^{ [NSFileManager.defaultManager removeItemAtURL:folder error:nil]; });
	}
	return self;
}

// MARK: Answers

- (void)answer:(NSInteger)request with:(VGIEvent *)fields {
	NSMutableDictionary *event = [fields mutableCopy];
	event[@"id"] = @(request);
	event[@"ok"] = @YES;
	_report(event);
}

- (void)fail:(NSInteger)request error:(NSError *)error {
	_report(@{ @"id" : @(request), @"ok" : @NO, @"reason" : error.userInfo[kReason] ?: @"failed", @"error" : error.localizedDescription ?: @"" });
}

/** The open request, which has its answer after this; 0 when it had one. */
- (NSInteger)finish {
	NSInteger request = _request;
	_request = 0;
	return request;
}

- (void)present:(UIViewController *)screen for:(NSInteger)request {
	UIViewController *presenter = vgi::presenter();
	if (!presenter) {
		[self fail:request error:problem(@"failed", @"The app has no window.")];
		return;
	}
	_request = request;
	[presenter presentViewController:screen animated:YES completion:nil];
	// A swipe down closes the photo picker without a call of its delegate.
	if (![screen isKindOfClass:UIActivityViewController.class]) {
		screen.presentationController.delegate = self;
	}
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)controller {
	[self cancelled];
}

- (void)cancelled {
	NSInteger request = [self finish];
	if (request != 0) {
		[self answer:request with:_saves ? @{ @"saved" : @NO } : @{ @"files" : @[] }];
	}
}

// MARK: Pick

- (void)pick:(NSInteger)request options:(NSDictionary *)options {
	_saves = NO;
	_accept = [[VGIAcceptFilter alloc] initWithList:options[@"accept"] ?: @""];
	_maxBytes = [options[@"maxBytes"] longLongValue];
	BOOL multiple = [options[@"multiple"] boolValue];
	NSString *source = options[@"source"];
	if ([source isEqualToString:@"photos"] || (![source isEqualToString:@"documents"] && _accept.isVisualMedia)) {
		PHPickerConfiguration *configuration = [PHPickerConfiguration new];
		configuration.selectionLimit = multiple ? 0 : 1;
		// JPEG and H.264 in place of the formats that only Apple's apps read.
		configuration.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
		if (_accept.takesImages != _accept.takesVideos) {
			configuration.filter = _accept.takesImages ? PHPickerFilter.imagesFilter : PHPickerFilter.videosFilter;
		}
		PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:configuration];
		picker.delegate = self;
		[self present:picker for:request];
		return;
	}
	UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:_accept.types];
	picker.allowsMultipleSelection = multiple;
	picker.delegate = self;
	[self present:picker for:request];
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
	[picker dismissViewControllerAnimated:YES completion:nil];
	NSInteger request = [self finish];
	if (request == 0) {
		return;
	}
	dispatch_group_t group = dispatch_group_create();
	NSMutableArray *files = [NSMutableArray new];
	__block NSError *failure = nil;
	for (NSUInteger index = 0; index < results.count; index++) {
		[files addObject:NSNull.null];
		dispatch_group_enter(group);
		[self load:results[index].itemProvider then:^(NSURL *url, NSString *name, NSError *error) {
			NSDictionary *file = url ? [self copy:url as:name error:&error] : nil;
			@synchronized(files) {
				if (file) {
					files[index] = file;
				} else {
					failure = failure ?: error;
				}
			}
			dispatch_group_leave(group);
		}];
	}
	dispatch_group_notify(group, _worker, ^{
		if (failure) {
			[self fail:request error:failure];
		} else {
			[self answer:request with:@{ @"files" : files }];
		}
	});
}

/** The file of a photo, which exists only while `then` runs. */
- (void)load:(NSItemProvider *)item then:(void (^)(NSURL *, NSString *, NSError *))then {
	NSString *chosen = nil;
	for (NSString *identifier in item.registeredTypeIdentifiers) {
		UTType *type = [UTType typeWithIdentifier:identifier];
		if (!type || !([type conformsToType:UTTypeImage] || [type conformsToType:UTTypeMovie])) {
			continue;
		}
		if ([_accept matches:@"" type:type.preferredMIMEType ?: @""]) {
			chosen = identifier;
			break;
		}
		chosen = chosen ?: identifier;
	}
	if (!chosen) {
		then(nil, nil, problem(@"wrong-type", @"The item is not a picture or a video."));
		return;
	}
	NSString *stem = item.suggestedName ?: @"photo";
	[item loadFileRepresentationForTypeIdentifier:chosen completionHandler:^(NSURL *url, NSError *error) {
		NSString *name = [stem.stringByDeletingPathExtension stringByAppendingPathExtension:url.pathExtension ?: @""] ?: stem;
		then(url, name, error ?: problem(@"unreadable", @"The photo cannot be read."));
	}];
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
	NSInteger request = [self finish];
	if (request == 0) {
		return;
	}
	if (_saves) {
		[self answer:request with:@{ @"saved" : @YES, @"location" : urls.firstObject.lastPathComponent ?: @"" }];
		return;
	}
	dispatch_async(_worker, ^{
		NSMutableArray *files = [NSMutableArray new];
		for (NSURL *url in urls) {
			BOOL scoped = [url startAccessingSecurityScopedResource];
			NSError *error = nil;
			NSDictionary *file = [self copy:url as:url.lastPathComponent error:&error];
			if (scoped) {
				[url stopAccessingSecurityScopedResource];
			}
			if (!file) {
				[self fail:request error:error];
				return;
			}
			[files addObject:file];
		}
		[self answer:request with:@{ @"files" : files }];
	});
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
	[self cancelled];
}

/** Copies a picked file into the cache and describes it; nil with an error. */
- (NSDictionary *)copy:(NSURL *)url as:(NSString *)given error:(NSError **)error {
	NSString *name = [VGIAcceptFilter safeFileName:given];
	NSString *type = [VGIAcceptFilter mimeOfName:name];
	if (![_accept matches:name type:type]) {
		*error = problem(@"wrong-type", [NSString stringWithFormat:@"\"%@\" is not a type that the app takes.", name]);
		return nil;
	}
	NSFileManager *manager = NSFileManager.defaultManager;
	NSDictionary *about = [manager attributesOfItemAtPath:url.path error:nil];
	if (_maxBytes > 0 && about.fileSize > (unsigned long long)_maxBytes) {
		*error = problem(@"too-large", [NSString stringWithFormat:@"\"%@\" is larger than %lld bytes.", name, _maxBytes]);
		return nil;
	}
	NSURL *folder = [_folder URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
	NSURL *target = [folder URLByAppendingPathComponent:name];
	NSError *cause = nil;
	if (![manager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:&cause] || ![manager copyItemAtURL:url toURL:target error:&cause]) {
		*error = problem(@"unreadable", cause.localizedDescription);
		return nil;
	}
	return @{
		@"name" : name,
		@"mime" : type,
		@"size" : @([manager attributesOfItemAtPath:target.path error:nil].fileSize),
		@"lastModified" : @((long long)((about.fileModificationDate ?: NSDate.date).timeIntervalSince1970 * 1000)),
		@"path" : target.path,
	};
}

// MARK: Save and share

- (void)save:(NSInteger)request options:(NSDictionary *)options {
	NSURL *source = [NSURL fileURLWithPath:options[@"path"] ?: @""];
	NSURL *folder = [_folder URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
	NSURL *named = [folder URLByAppendingPathComponent:[VGIAcceptFilter safeFileName:options[@"name"] ?: @""]];
	dispatch_async(_worker, ^{
		// The dialog takes the name from the file.
		NSFileManager *manager = NSFileManager.defaultManager;
		NSError *error = nil;
		BOOL copied = [manager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:&error] && [manager copyItemAtURL:source toURL:named error:&error];
		dispatch_async(dispatch_get_main_queue(), ^{
			if (!copied) {
				[self fail:request error:problem(@"unreadable", error.localizedDescription)];
				return;
			}
			self->_saves = YES;
			UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForExportingURLs:@[ named ] asCopy:YES];
			picker.delegate = self;
			[self present:picker for:request];
		});
	});
}

- (void)share:(NSInteger)request options:(NSDictionary *)options {
	NSMutableArray *items = [NSMutableArray new];
	NSString *text = options[@"text"];
	if (text.length > 0) {
		[items addObject:text];
	}
	for (NSString *path in options[@"files"]) {
		if (![NSFileManager.defaultManager isReadableFileAtPath:path]) {
			[self fail:request error:problem(@"unreadable", [NSString stringWithFormat:@"\"%@\" cannot be read.", path.lastPathComponent])];
			return;
		}
		[items addObject:[NSURL fileURLWithPath:path]];
	}
	UIActivityViewController *sheet = [[UIActivityViewController alloc] initWithActivityItems:items applicationActivities:nil];
	NSString *title = options[@"title"];
	if (title.length > 0) {
		[sheet setValue:title forKey:@"subject"];
	}
	UIView *view = vgi::game().view;
	// An iPad shows the sheet at a place of the window.
	sheet.popoverPresentationController.sourceView = view;
	sheet.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(view.bounds), CGRectGetMaxY(view.bounds), 1, 1);
	__weak VGIFileExchange *weakSelf = self;
	sheet.completionWithItemsHandler = ^(UIActivityType, BOOL, NSArray *, NSError *) {
		NSInteger open = [weakSelf finish];
		if (open != 0) {
			[weakSelf answer:open with:@{}];
		}
	};
	[self present:sheet for:request];
}

@end
