#import "downloads.h"

#import <CommonCrypto/CommonDigest.h>

static const NSTimeInterval kProgressPause = 0.25;

@interface VGIDownload : NSObject
@property(nonatomic) NSInteger request;
@property(nonatomic, copy) NSString *key;
@property(nonatomic, copy) NSString *path;
@end

@implementation VGIDownload
@end

@interface VGIDownloads () <NSURLSessionDownloadDelegate>
@end

/** Everything runs on `_queue`. */
@implementation VGIDownloads {
	VGIReport _progress;
	VGIReport _report;
	NSOperationQueue *_queue;
	NSURLSession *_session;
	NSURL *_folder;
	NSMutableArray<VGIDownload *> *_running;
	/** Why the file of a key is not there, for the end of its task. */
	NSMutableDictionary<NSString *, NSDictionary *> *_problems;
	NSTimeInterval _reported;
}

- (instancetype)initWithProgress:(VGIReport)progress report:(VGIReport)report {
	if ((self = [super init])) {
		_progress = [progress copy];
		_report = [report copy];
		_queue = [NSOperationQueue new];
		_queue.maxConcurrentOperationCount = 1;
		_running = [NSMutableArray new];
		_problems = [NSMutableDictionary new];
		NSURL *support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
		_folder = [support URLByAppendingPathComponent:@"vuegodot_downloads" isDirectory:YES];
	}
	return self;
}

/** Starts late: an app without downloads has no background session. */
- (NSURLSession *)session {
	if (!_session) {
		[NSFileManager.defaultManager createDirectoryAtURL:_folder withIntermediateDirectories:YES attributes:nil error:nil];
		NSString *name = [NSString stringWithFormat:@"%@.vuegodot.downloads", NSBundle.mainBundle.bundleIdentifier];
		NSURLSessionConfiguration *configuration = [NSURLSessionConfiguration backgroundSessionConfigurationWithIdentifier:name];
		_session = [NSURLSession sessionWithConfiguration:configuration delegate:self delegateQueue:_queue];
	}
	return _session;
}

/** A complete file waits here until the app asks for it. */
- (NSURL *)stagedFor:(NSString *)key {
	NSData *bytes = [key dataUsingEncoding:NSUTF8StringEncoding];
	unsigned char digest[CC_SHA256_DIGEST_LENGTH];
	CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
	NSMutableString *name = [NSMutableString new];
	for (int index = 0; index < 16; index++) {
		[name appendFormat:@"%02x", digest[index]];
	}
	return [_folder URLByAppendingPathComponent:name];
}

- (void)start:(NSInteger)request options:(NSDictionary *)options {
	VGIDownload *download = [VGIDownload new];
	download.request = request;
	download.key = options[@"key"];
	download.path = options[@"path"];
	NSURL *url = [NSURL URLWithString:options[@"url"] ?: @""];
	[_queue addOperationWithBlock:^{
		[self->_running addObject:download];
		[self.session getAllTasksWithCompletionHandler:^(NSArray<NSURLSessionTask *> *tasks) {
			[self->_queue addOperationWithBlock:^{ [self begin:download url:url tasks:tasks]; }];
		}];
	}];
}

- (void)begin:(VGIDownload *)download url:(NSURL *)url tasks:(NSArray<NSURLSessionTask *> *)tasks {
	if (![_running containsObject:download]) {
		return;
	}
	if ([[self stagedFor:download.key] checkResourceIsReachableAndReturnError:nil]) {
		[self end:download.key error:nil];
		return;
	}
	for (NSURLSessionTask *task in tasks) {
		if ([task.taskDescription isEqualToString:download.key] && task.state != NSURLSessionTaskStateCompleted && task.state != NSURLSessionTaskStateCanceling) {
			[task resume];
			return;
		}
	}
	if (![@[ @"https", @"http" ] containsObject:url.scheme.lowercaseString ?: @""]) {
		[self end:download.key error:@{ @"reason" : @"network", @"error" : @"This address cannot be loaded." }];
		return;
	}
	NSURLSessionDownloadTask *task = [self.session downloadTaskWithURL:url];
	task.taskDescription = download.key;
	[task resume];
}

- (void)cancel:(NSInteger)request {
	[_queue addOperationWithBlock:^{
		for (VGIDownload *download in [self->_running copy]) {
			if (download.request == request) {
				[self->_running removeObject:download];
				if ([self runningFor:download.key].count == 0) {
					[self stopTasksOf:download.key];
				}
			}
		}
	}];
}

- (void)stopTasksOf:(NSString *)key {
	[self.session getAllTasksWithCompletionHandler:^(NSArray<NSURLSessionTask *> *tasks) {
		for (NSURLSessionTask *task in tasks) {
			if ([task.taskDescription isEqualToString:key]) {
				[task cancel];
			}
		}
	}];
}

- (NSArray<VGIDownload *> *)runningFor:(NSString *)key {
	return [_running filteredArrayUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(VGIDownload *download, NSDictionary *) {
		return [download.key isEqualToString:key];
	}]];
}

/** Answers all requests for a key. Without an error its file is staged. */
- (void)end:(NSString *)key error:(NSDictionary *)problem {
	NSArray<VGIDownload *> *downloads = [self runningFor:key];
	[_running removeObjectsInArray:downloads];
	NSURL *staged = [self stagedFor:key];
	for (VGIDownload *download in downloads) {
		NSDictionary *failure = problem;
		if (!failure) {
			NSURL *target = [NSURL fileURLWithPath:download.path];
			NSError *error = nil;
			[NSFileManager.defaultManager removeItemAtURL:target error:nil];
			if (![NSFileManager.defaultManager copyItemAtURL:staged toURL:target error:&error]) {
				failure = @{ @"reason" : @"storage", @"error" : error.localizedDescription ?: @"" };
			}
		}
		NSMutableDictionary *answer = [NSMutableDictionary dictionaryWithDictionary:failure ?: @{}];
		answer[@"id"] = @(download.request);
		answer[@"ok"] = @(failure == nil);
		_report(answer);
	}
	if (downloads.count > 0) {
		[NSFileManager.defaultManager removeItemAtURL:staged error:nil];
	}
}

// MARK: The session

- (void)URLSession:(NSURLSession *)session
				 downloadTask:(NSURLSessionDownloadTask *)task
				 didWriteData:(int64_t)bytes
			totalBytesWritten:(int64_t)received
	totalBytesExpectedToWrite:(int64_t)total {
	NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
	if (now - _reported < kProgressPause) {
		return;
	}
	NSMutableArray *items = [NSMutableArray new];
	for (VGIDownload *download in [self runningFor:task.taskDescription]) {
		[items addObject:@{ @"id" : @(download.request), @"received" : @(received), @"total" : @(MAX(total, 0)) }];
	}
	if (items.count > 0) {
		_reported = now;
		_progress(@{ @"items" : items });
	}
}

/** iOS removes its file after this. */
- (void)URLSession:(NSURLSession *)session downloadTask:(NSURLSessionDownloadTask *)task didFinishDownloadingToURL:(NSURL *)file {
	NSString *key = task.taskDescription ?: @"";
	NSInteger status = [task.response isKindOfClass:NSHTTPURLResponse.class] ? ((NSHTTPURLResponse *)task.response).statusCode : 0;
	if (status < 200 || status > 299) {
		_problems[key] = @{ @"reason" : @"http", @"error" : [NSString stringWithFormat:@"The server answered %ld.", (long)status] };
		return;
	}
	NSURL *staged = [self stagedFor:key];
	NSError *error = nil;
	[NSFileManager.defaultManager removeItemAtURL:staged error:nil];
	if (![NSFileManager.defaultManager moveItemAtURL:file toURL:staged error:&error]) {
		_problems[key] = @{ @"reason" : @"storage", @"error" : error.localizedDescription ?: @"" };
	}
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error {
	NSString *key = task.taskDescription ?: @"";
	NSDictionary *problem = _problems[key];
	[_problems removeObjectForKey:key];
	if (error) {
		// Only cancel: ends a task this way, and nobody waits for it then.
		if ([error.domain isEqualToString:NSURLErrorDomain] && error.code == NSURLErrorCancelled) {
			return;
		}
		BOOL full = ([error.domain isEqualToString:NSPOSIXErrorDomain] && error.code == ENOSPC) ||
				([error.domain isEqualToString:NSURLErrorDomain] && error.code <= NSURLErrorCannotCreateFile && error.code >= NSURLErrorCannotMoveFile);
		problem = @{ @"reason" : full ? @"storage" : @"network", @"error" : error.localizedDescription ?: @"" };
	}
	[self end:key error:problem];
}

@end
