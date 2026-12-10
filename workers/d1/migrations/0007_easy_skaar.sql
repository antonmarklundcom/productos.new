CREATE TABLE `visit_counts` (
	`dim` text NOT NULL,
	`day` text NOT NULL,
	`key` text NOT NULL,
	`views` integer DEFAULT 0 NOT NULL,
	`visitors` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`dim`, `day`, `key`)
);
--> statement-breakpoint
CREATE TABLE `visit_salts` (
	`day` text PRIMARY KEY NOT NULL,
	`salt` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `visit_visitors` (
	`day` text NOT NULL,
	`visitor` text NOT NULL,
	`views` integer DEFAULT 0 NOT NULL,
	`minute` integer DEFAULT 0 NOT NULL,
	`minute_views` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `visitor`)
);
