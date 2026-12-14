"""initial schema: users, jobs, clips

Revision ID: 0001
Revises:
Create Date: 2026-06-20
"""
from __future__ import annotations
import sqlalchemy as sa
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("email", sa.String, nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_table(
        "jobs",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("user_id", sa.String, sa.ForeignKey("users.id"), nullable=True),
        sa.Column("state", sa.String, nullable=False, server_default="uploaded"),
        sa.Column("template", sa.String, nullable=True),
        sa.Column("music", sa.String, nullable=True),
        sa.Column("length", sa.String, nullable=False, server_default="short"),
        sa.Column("source_key", sa.String, nullable=True),
        sa.Column("preview_key", sa.String, nullable=True),
        sa.Column("hd_key", sa.String, nullable=True),
        sa.Column("extra_media_keys", sa.String, nullable=True),
        sa.Column("error", sa.String, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("source_deleted_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_table(
        "clips",
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("job_id", sa.String, sa.ForeignKey("jobs.id"), nullable=False),
        sa.Column("title", sa.String, nullable=False, server_default="My Trip"),
        sa.Column("thumbnail_key", sa.String, nullable=True),
        sa.Column("duration_sec", sa.Integer, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )


def downgrade() -> None:
    op.drop_table("clips")
    op.drop_table("jobs")
    op.drop_table("users")
