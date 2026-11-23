-- The upload that creates a story remembers whether it is synthetic.
-- Copied into videos.synthetic by the video insert. Local only. Not applied remotely.
-- 0007 is the problem-room tables. Pull request 10 also used 0007; a rebase of that pull request renumbers its file.
ALTER TABLE `uploads` ADD `synthetic` integer DEFAULT 0 NOT NULL;
